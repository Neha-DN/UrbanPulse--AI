# UrbanPulse AI — Remote PostgreSQL Setup & Migration Guide

The deployed UrbanPulse AI backend runs in a cloud container and **cannot reach `localhost` / `127.0.0.1`** on your local Windows computer. To eliminate `DATABASE_NOT_CONFIGURED`, point the deployed runtime at a **remotely hosted PostgreSQL 15–18 database** (such as Google Cloud SQL, Neon, Supabase, AWS RDS, Render, or Railway) using discrete `SQL_*` secrets.

> Firebase Google Sign-In (`urbanpulse-ai-e9607`) verifies tokens independently and is **not** modified by this setup. Once PostgreSQL is connected, Google Sign-In automatically links/creates the user record in `public.users` with `role = 'CITIZEN'` by default (existing `WORKER` / `ADMINISTRATOR` roles are preserved).

---

## 1. Required Runtime Environment Variables (Secrets)

Configure these in **AI Studio Secrets / Cloud Run Environment Variables** (never commit secrets to git):

### Option A — Managed Remote PostgreSQL over TCP (recommended for Neon, Supabase, RDS, Railway, Render, Cloud SQL public IP)
| Variable | Example / Value | Notes |
| --- | --- | --- |
| `SQL_HOST` | `ep-example.us-east-2.aws.neon.tech` | Hostname **only** (no `postgres://`, no `/dbname`, never `localhost`). Use the **direct** (non-`-pooler`) host for migrations if available. |
| `SQL_PORT` | `5432` | Default `5432` (validated `1–65535`) |
| `SQL_DB_NAME` | `neondb` (or `urbanpulse`) | Exact database name from your Neon dashboard |
| `SQL_USER` | `neondb_owner` | Exact database role from your Neon dashboard |
| `SQL_PASSWORD` | `<secret>` | Required for remote TCP connections |
| `SQL_SSL` | `true` | **Required for Neon** (also enforced automatically for `*.neon.tech` hosts with TLS SNI even if an old `SQL_SSL=false` exists) |
| `SQL_SSL_CA` | *(optional)* | PEM CA certificate (escape newlines as `\n`) if required |

> **Where to enter these in Google AI Studio:** Open **Settings (gear icon) → Secrets** (or **Environment Variables**), add/update each variable above, and restart/redeploy the app. Note that this project does not commit a `.env` file; AI Studio injects Secrets directly into the Cloud Run backend process.

### Option B — Google Cloud SQL Auth Proxy Unix Socket
| Variable | Example / Value | Notes |
| --- | --- | --- |
| `SQL_CONNECTION_MODE` | `cloudsql` | Optional — socket paths starting with `/` are auto-detected |
| `SQL_HOST` | `/cloudsql/PROJECT:REGION:INSTANCE` | Also supports `/app/cloudsql/...` |
| `SQL_DB_NAME` | `urbanpulse` | Target database name |
| `SQL_USER` | `urbanpulse_app` | Database user |
| `SQL_PASSWORD` | `<secret>` | Database user password |

Optional migration-only overrides: `SQL_ADMIN_USER` and `SQL_ADMIN_PASSWORD` (used only by `src/db/drizzle.config.ts`; otherwise falls back to `SQL_USER` / `SQL_PASSWORD`).

---

## 2. Migration Compatibility Verification

All three migrations in `drizzle/` are now registered in `drizzle/meta/_journal.json` and match `src/db/schema.ts`:

1. `drizzle/0000_init_urbanpulse.sql` — Creates the 25 core tables and enums.
2. `drizzle/0001_native_auth.sql` — Adds `password_hash`, `token_version`, `auth_sessions`, and `password_reset_tokens` (drops legacy non-null `firebase_uid`).
3. `drizzle/0002_hybrid_google_auth.sql` — **Idempotent**. Ensures `password_hash text NOT NULL DEFAULT ''`, `token_version integer NOT NULL DEFAULT 0`, nullable unique `firebase_uid text` (`users_firebase_uid_unique`), `auth_sessions`, and `password_reset_tokens`. Safe on top of `0000` alone **or** `0000 + 0001`.

---

## 3. Exact Migration & Verification Commands

Run these from a shell with the **remote** `SQL_HOST`, `SQL_PORT`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD` (and `SQL_SSL=true` for TCP) set:

### Using Drizzle Kit (recommended — applies `0000` → `0001` → `0002`)
```bash
npm run db:migrate
npm run db:seed
npm run db:check
```

### Or using `psql` directly
```bash
# 1) Fresh database only (creates the 25 core tables):
psql "host=$SQL_HOST port=${SQL_PORT:-5432} dbname=$SQL_DB_NAME user=$SQL_USER sslmode=require" -f drizzle/0000_init_urbanpulse.sql

# 2) Existing or fresh database (enables hybrid Google Sign-In + native email/password auth):
psql "host=$SQL_HOST port=${SQL_PORT:-5432} dbname=$SQL_DB_NAME user=$SQL_USER sslmode=require" -f drizzle/0002_hybrid_google_auth.sql

# 3) Seed initial departments, SLA policies, and recovery facilities:
npm run db:seed

# 4) Verify live connectivity and all 27 tables + users.firebase_uid:
npm run db:check
```

---

## 4. Verify Deployed Backend

After saving the secrets and restarting the server:

1. `GET /api/health` — confirms `database.configured: true`, `sslMode`, `isUnixSocket`, and `missingVars: []`.
2. `GET /api/health/db` — performs an on-demand live PostgreSQL query and verifies all 27 tables (`missingTables: []`).
3. Sign in with **Continue with Google** on `/auth` — verifies Firebase token, links/creates the user in `public.users` (`CITIZEN` default), and starts a revocable JWT session.
