# UrbanPulse AI — Complete Setup, Operations & Demo Guide

This guide covers running the full UrbanPulse AI application (Citizen, Worker, and Administrator portals, Express API, Drizzle/PostgreSQL schema with all 25 core tables plus `auth_sessions` and `password_reset_tokens`, native bcrypt/JWT authentication with session revocation, private evidence uploads, honest AI registry, 8-class waste tracking, facility matching, SLA escalation, and KarmaScore).

> **Windows PostgreSQL 18 users:** See [`docs/WINDOWS_POSTGRESQL_18_SETUP.md`](./WINDOWS_POSTGRESQL_18_SETUP.md) for exact PowerShell / `psql` commands targeting an existing local `urbanpulse` database.

---

## 1. Environment Variables (`.env`)

Copy `.env.example` to `.env` and fill in your credentials (never commit `.env`):

### Database (Local PostgreSQL first; Cloud SQL compatible)
```env
# Local TCP mode (default)
SQL_CONNECTION_MODE="local"
SQL_HOST="127.0.0.1"
SQL_PORT="5432"
SQL_DB_NAME="urbanpulse"
SQL_USER="urbanpulse_app"
SQL_PASSWORD="YOUR_STRONG_LOCAL_PASSWORD"
SQL_SSL="false"

# Optional admin connection used for Drizzle migrations
SQL_ADMIN_USER="postgres"
SQL_ADMIN_PASSWORD="YOUR_POSTGRES_ADMIN_PASSWORD"

# For Google Cloud SQL later (no schema redesign required):
# SQL_CONNECTION_MODE="cloudsql"
# SQL_HOST="/cloudsql/PROJECT:REGION:INSTANCE"
# SQL_DB_NAME="urbanpulse"
# SQL_USER="urbanpulse_app"
# SQL_PASSWORD="YOUR_CLOUDSQL_PASSWORD"
```

### Native Backend Authentication (bcrypt + JWT)
```env
# Generate a strong random secret for production (e.g. openssl rand -hex 32)
# If omitted in local dev, the server uses an ephemeral random secret per process restart.
JWT_SECRET="replace-with-64-char-hex-secret"
JWT_EXPIRES_IN="7d"

# Optional one-time secret required to claim the very first ADMINISTRATOR account
# via POST /api/auth/bootstrap-admin when zero admins exist in PostgreSQL.
BOOTSTRAP_ADMIN_SECRET=""

# Optional outbound SMTP settings for sending password reset verification emails.
# Leave blank if email delivery is not configured yet (tokens are hashed in DB and never leaked).
SMTP_HOST=""
SMTP_PORT="587"
SMTP_USER=""
SMTP_PASSWORD=""
EMAIL_FROM=""
```

### Optional AI Endpoints & Gemini Contextual Explainer
```env
# Existing Gemini key for contextual text explanations (never fabricates CV predictions)
GEMINI_API_KEY="YOUR_GEMINI_API_KEY"

# Optional trained CV inference endpoints/checkpoints — leave blank to return MODEL_NOT_AVAILABLE honestly
CIVIC_DETECTOR_SERVICE_URL=""
CIVIC_DETECTOR_CHECKPOINT_PATH=""
WASTE_CLASSIFIER_SERVICE_URL=""
WASTE_CLASSIFIER_CHECKPOINT_PATH=""
EVIDENCE_CHECKER_SERVICE_URL=""
```

---

## 2. Exact Commands to Run

```bash
# 1. Install dependencies
npm install

# 2. Apply migrations (preserves all 25 core tables + adds native auth columns & session/reset tables)
psql -U postgres -d urbanpulse -f drizzle/0000_init_urbanpulse.sql
psql -U postgres -d urbanpulse -f drizzle/0001_native_auth.sql
# (Or with Drizzle Kit once SQL_* vars are set: npm run db:migrate)

# 3. Verify PostgreSQL 18 connectivity, schema tables, and native auth columns
npm run db:check

# 4. Run baseline seed for municipal departments & 24h SLA policies (no fake complaints)
npm run db:seed

# 5. Run domain logic unit tests
npx tsx --test tests/domainLogic.test.ts

# 6. Type-check & build production bundle
npx tsc --noEmit
npm run build

# 7. Start the full-stack server (Express + Vite in dev, or built dist in prod)
npm run dev
# Production: npm run start
```

---

## 3. Native Auth Security Architecture

- **Password hashing**: `bcryptjs` (cost factor 12). Plaintext passwords are never logged or stored.
- **Sessions & tokens**: HS256 JWTs signed with `JWT_SECRET` (or ephemeral CSPRNG secret if unset) paired with PostgreSQL `auth_sessions` rows (`jti`, expiry, `revoked_at`) and `users.token_version` so logout, logout-all, password change, password reset, and admin deactivation immediately invalidate active tokens.
- **Transport**: Persistent browser sessions use `HttpOnly` cookies (`up_session`, `SameSite=None; Secure; Partitioned` over HTTPS/production, `SameSite=Lax` over local HTTP) with `credentials: 'include'`. Optional Bearer tokens are kept strictly in JavaScript memory — never in `localStorage` or `sessionStorage`.
- **CSRF protection**: Cookie-authenticated state-changing requests (`POST`, `PATCH`, `PUT`, `DELETE`) require `X-Requested-With: UrbanPulse` or a matching `Origin` header.
- **Role enforcement**: Citizen self-registration (`POST /api/auth/register`) unconditionally assigns `CITIZEN`. Worker and Administrator accounts are created only via `/api/admin/workers`, `/api/admin/users`, or the one-time locked `/api/auth/bootstrap-admin` route when zero admins exist.
- **Password reset**: `POST /api/auth/forgot-password` creates a single-use 32-byte token expiring in 30 minutes and stores only its SHA-256 hash in `password_reset_tokens`. No reset tokens are ever returned in API responses or fabricated as sent emails.

---

## 4. End-to-End Flow Once PostgreSQL Is Connected

1. **First-Run Administrator Setup**: Open `/auth` → **Admin Setup** tab (only visible while zero `ADMINISTRATOR` rows exist in PostgreSQL) and create your initial administrator account. That tab locks permanently afterward.
2. **Optional `[DEMO]` Data**: In **Admin → Command Center**, click **Seed [DEMO] Sample Data** to insert clearly tagged `[DEMO]` recovery facilities, departments, and sample records.
3. **Citizen Registration & Reporting**: Register a citizen account in `/auth`, open `/citizen/report`, attach photo evidence, pick GPS or map coordinates, optionally check honest AI fallback (`MODEL_NOT_AVAILABLE`), and submit.
4. **Admin Worker/Admin Creation**: In `/admin/operations`, create new `WORKER` accounts (or promote an existing citizen email) under **Workers**, or create new `ADMINISTRATOR`/`WORKER` accounts under **Users & Access**.
5. **Worker Completion & Drainage Relay**: Sign in as the worker in `/worker/tasks`. Acknowledge → Start Work → add note → upload a distinct **after** photo.
6. **Evidence Verification & Closure**: In `/admin/complaints`, inspect authenticated before/after photos and approve closure once linked follow-up tasks finish.
7. **KarmaScore & Notifications**: Check `/citizen/karma` and `/citizen/notifications` for duplicate-safe Karma transactions and updates.
8. **8-Class Waste Tracking & Facility Matching**: Create waste records using the 8 MobileNetV3-Small classes (or manual `OTHER`, excluded from AI & auto-matching) and step through the 10-stage custody timeline.

---

## 5. External Items Requiring Manual Setup

- **PostgreSQL instance** (local TCP service or Google Cloud SQL PostgreSQL). Paid Cloud SQL provisioning was intentionally skipped.
- **Persistent `JWT_SECRET`** environment variable for production so tokens survive server restarts.
- **SMTP email provider** (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `EMAIL_FROM`) for outbound password reset emails.
- **Trained CV checkpoints** served behind HTTP endpoints referenced by `CIVIC_DETECTOR_SERVICE_URL` / `WASTE_CLASSIFIER_SERVICE_URL` / `EVIDENCE_CHECKER_SERVICE_URL`.
- **Cloud object storage** (Google Cloud Storage) if deploying across ephemeral/multi-instance containers.
