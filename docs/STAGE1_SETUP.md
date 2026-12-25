# UrbanPulse AI — Stage 1 Setup & Architecture Guide

## 1. Local PostgreSQL Setup (No Paid Cloud SQL Provisioned)

1. Install PostgreSQL 15+ locally and start the service.
2. Create the database and roles:
   ```sql
   CREATE DATABASE urbanpulse_ai;
   CREATE USER urbanpulse_app WITH PASSWORD 'replace-with-strong-local-password';
   GRANT CONNECT ON DATABASE urbanpulse_ai TO urbanpulse_app;
   \c urbanpulse_ai
   GRANT USAGE, CREATE ON SCHEMA public TO urbanpulse_app;
   ```
3. Copy `.env.example` to `.env` and fill in:
   - `SQL_CONNECTION_MODE="local"`
   - `SQL_HOST="127.0.0.1"`
   - `SQL_PORT="5432"`
   - `SQL_DB_NAME="urbanpulse_ai"`
   - `SQL_USER="urbanpulse_app"`
   - `SQL_PASSWORD="<your-local-password>"`
   - `SQL_ADMIN_USER="postgres"`
   - `SQL_ADMIN_PASSWORD="<your-postgres-admin-password>"`
   - `SQL_SSL="false"`
4. Apply the schema migrations (baseline 25 tables + native auth migration):
   ```bash
   npm run db:migrate
   # OR apply the SQL files directly in order:
   psql -U postgres -d urbanpulse_ai -f drizzle/0000_init_urbanpulse.sql
   psql -U postgres -d urbanpulse_ai -f drizzle/0001_native_auth.sql
   ```
   (Optional baseline seed for municipal departments and default 24-hour SLA policies: `npx tsx src/db/seed.ts`)

## 2. Switching Later to Google Cloud SQL (Zero Schema Redesign)

When ready to deploy with Cloud SQL for PostgreSQL:
1. Provision a Cloud SQL PostgreSQL instance and run the same `0000_init_urbanpulse.sql` and `0001_native_auth.sql` migrations.
2. Change **only** environment variables:
   ```env
   SQL_CONNECTION_MODE="cloudsql"
   SQL_HOST="/cloudsql/<PROJECT_ID>:<REGION>:<INSTANCE_NAME>"
   SQL_DB_NAME="urbanpulse_ai"
   SQL_USER="urbanpulse_app"
   SQL_PASSWORD="<secret-manager-value>"
   SQL_SSL="false"
   ```
3. `src/db/index.ts` and `src/db/drizzle.config.ts` automatically switch from TCP `host:port` to the Cloud SQL Auth Proxy Unix socket without altering any schema or query code.

## 3. Native Backend Authentication Setup

UrbanPulse AI uses **native Express + PostgreSQL authentication** (`bcryptjs` cost 12, HS256 JWTs, `auth_sessions` revocation, `password_reset_tokens`). No third-party auth provider is required.

1. Set a strong secret in `.env` (production):
   ```env
   JWT_SECRET="<output of openssl rand -hex 32>"
   JWT_EXPIRES_IN="7d"
   ```
2. Optionally set `BOOTSTRAP_ADMIN_SECRET` to protect the one-time first-run administrator setup route (`POST /api/auth/bootstrap-admin`), which locks permanently once any `ADMINISTRATOR` exists.
3. Optionally configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, and `EMAIL_FROM` for outbound password reset verification emails.
4. Never expose `JWT_SECRET`, `SQL_PASSWORD`, `SMTP_PASSWORD`, `BOOTSTRAP_ADMIN_SECRET`, or `GEMINI_API_KEY` with a `VITE_` prefix.

## 4. AI Model Compatibility & Honest Fallback Policy

- Waste classification strictly reserves the **8 MobileNetV3-Small target classes**:
  `ORGANIC`, `PLASTIC`, `PAPER`, `METAL`, `GLASS`, `TEXTILE`, `E_WASTE`, `RESIDUAL`.
- Manual `OTHER` is enforced at the PostgreSQL schema level via `CHECK` constraint (`is_manual_other = false OR (material_class IS NULL AND manual_other_description IS NOT NULL)`).
- When external inference checkpoints are unset, `/api/ai/status` and analysis endpoints return `MODEL_NOT_AVAILABLE` with zero fabricated confidence scores or accuracy claims.
