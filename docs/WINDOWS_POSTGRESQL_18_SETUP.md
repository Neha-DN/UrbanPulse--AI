# UrbanPulse AI — Windows Local PostgreSQL 18 Setup Guide

This guide connects UrbanPulse AI to your **existing Windows PostgreSQL 18** installation and your existing **`urbanpulse`** database using **native Express + PostgreSQL authentication** (`bcryptjs` + JWT sessions — no Firebase).

> **Important:** The remote AI Studio preview sandbox cannot directly reach `127.0.0.1:5432` on your Windows PC. Run these steps when running the project locally on Windows (or switch `SQL_CONNECTION_MODE="cloudsql"` later for Cloud SQL deployment).

---

## 1. Confirm PostgreSQL 18 Service Is Running (PowerShell)

Open **PowerShell** on Windows and run:

```powershell
Get-Service postgresql*
```

If the status is `Stopped`, start it (replace service name if needed):

```powershell
Start-Service postgresql-x64-18
```

Verify `psql` is available (typical PostgreSQL 18 path on Windows):

```powershell
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" --version
```

---

## 2. Verify Your Existing `urbanpulse` Database & Application User

Connect with `psql` as `postgres` (you will be prompted for your `postgres` password):

```powershell
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" -h 127.0.0.1 -p 5432 -U postgres -d urbanpulse
```

Inside `psql`, inspect existing tables **without modifying anything**:

```sql
\dt public.*
\du
```

Ensure your application user (example: `urbanpulse_app`) has the required permissions on `urbanpulse` (replace `urbanpulse_app` with your actual existing DB user name):

```sql
GRANT CONNECT ON DATABASE urbanpulse TO urbanpulse_app;
GRANT USAGE, CREATE ON SCHEMA public TO urbanpulse_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO urbanpulse_app;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO urbanpulse_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO urbanpulse_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO urbanpulse_app;
```

Exit `psql` with `\q`.

---

## 3. Configure `.env` on Windows

In the project root folder, copy the template:

```powershell
Copy-Item .env.example .env
```

Generate a strong persistent `JWT_SECRET` in PowerShell:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Edit `.env` with your real local credentials (never commit `.env`):

```env
NODE_ENV="development"
PORT="3000"
APP_URL="http://localhost:3000"
CORS_ALLOWED_ORIGINS="http://localhost:3000,http://127.0.0.1:3000"

SQL_CONNECTION_MODE="local"
SQL_HOST="127.0.0.1"
SQL_PORT="5432"
SQL_DB_NAME="urbanpulse"
SQL_USER="YOUR_EXISTING_APP_DB_USER"
SQL_PASSWORD="YOUR_EXISTING_APP_DB_PASSWORD"
SQL_ADMIN_USER="postgres"
SQL_ADMIN_PASSWORD="YOUR_POSTGRES_ADMIN_PASSWORD"
SQL_SSL="false"

JWT_SECRET="PASTE_64_CHAR_HEX_SECRET_HERE"
JWT_EXPIRES_IN="24h"
BOOTSTRAP_ADMIN_SECRET=""

# Optional SMTP (for sending password reset verification links)
SMTP_HOST=""
SMTP_PORT="587"
SMTP_USER=""
SMTP_PASSWORD=""
EMAIL_FROM=""

# Optional Gemini contextual text explanation
GEMINI_API_KEY=""

# Optional external CV inference services (blank = honest MODEL_NOT_AVAILABLE)
CIVIC_DETECTOR_SERVICE_URL=""
CIVIC_DETECTOR_CHECKPOINT_PATH=""
WASTE_CLASSIFIER_SERVICE_URL=""
WASTE_CLASSIFIER_CHECKPOINT_PATH=""
EVIDENCE_CHECKER_SERVICE_URL=""
```

---

## 4. Test Connectivity & Inspect Existing Schema (Read-Only)

Run the built-in read-only compatibility checker before executing any migrations:

```powershell
npm install
npm run db:check
```

It reports:
- Actual PostgreSQL 18 server version, connected database, and user
- How many of the 25 core UrbanPulse tables and 2 native auth tables (`auth_sessions`, `password_reset_tokens`) already exist
- Any unrelated pre-existing tables (left untouched)
- Whether `users` has `password_hash`, `token_version`, or a legacy `firebase_uid` column
- Count of `ADMINISTRATOR` accounts

---

## 5. Apply Migrations Safely (PostgreSQL 18)

### Case A — Existing `urbanpulse` DB does NOT have UrbanPulse tables yet
Run both migrations in order:

```powershell
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" -h 127.0.0.1 -p 5432 -U postgres -d urbanpulse -v ON_ERROR_STOP=1 -f drizzle/0000_init_urbanpulse.sql
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" -h 127.0.0.1 -p 5432 -U postgres -d urbanpulse -v ON_ERROR_STOP=1 -f drizzle/0001_native_auth.sql
```

*(Note: After running `0000` manually as `postgres`, re-run the `GRANT` statements in Step 2 so your app user owns access to the new tables and sequences.)*

### Case B — Existing `urbanpulse` DB ALREADY has the 25 Stage 1 tables
Run **only** the idempotent native auth migration:

```powershell
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" -h 127.0.0.1 -p 5432 -U postgres -d urbanpulse -v ON_ERROR_STOP=1 -f drizzle/0001_native_auth.sql
```

Then re-run:

```powershell
npm run db:check
npm run db:seed
```

`npm run db:seed` safely inserts baseline municipal departments and default 24-hour SLA policies (`ON CONFLICT DO NOTHING`) without fabricating any complaints or AI results.

---

## 6. Start UrbanPulse AI & Verify Live Auth

```powershell
npm run dev
```

1. Open `http://localhost:3000` and click **Test PostgreSQL** — verify it returns your actual PostgreSQL 18 version, `urbanpulse`, and `27/27` tables ready.
2. Open `http://localhost:3000/auth` → **Admin Setup** tab to create the initial `ADMINISTRATOR` account (locks permanently afterward).
3. Test **Register as Citizen**, **Sign In**, **Sign Out**, **Profile / Change Password**, and **Admin → Operations** to create `WORKER` / `ADMINISTRATOR` accounts.
4. Keep your existing local 8-class dataset, training scripts, and checkpoints untouched — UrbanPulse AI preserves `MODEL_NOT_AVAILABLE` honesty until you configure real CV service URLs/checkpoints.

---

## 7. Switching Later to Google Cloud SQL (Zero Schema Redesign)

Only update `.env`:

```env
SQL_CONNECTION_MODE="cloudsql"
SQL_HOST="/cloudsql/PROJECT_ID:REGION:INSTANCE_NAME"
SQL_DB_NAME="urbanpulse"
SQL_USER="urbanpulse_app"
SQL_PASSWORD="CLOUD_SQL_SECRET_PASSWORD"
SQL_SSL="false"
```

---

## 8. Common Windows PostgreSQL 18 Troubleshooting

- **`ECONNREFUSED 127.0.0.1:5432`**: PostgreSQL service is stopped or running on a different port (check `postgresql.conf` `port =`).
- **`password authentication failed`**: Verify `SQL_PASSWORD` matches the password set for `SQL_USER` (no extra spaces or unescaped `#`/quotes).
- **`permission denied for schema public` or `permission denied for table ...`**: Re-run the `GRANT` block in Step 2 as `postgres`.
- **Legacy `users` rows cannot sign in after migration**: `0001_native_auth.sql` sets `password_hash = ''` for legacy rows without passwords so they safely fail login until reset via `/auth` or an admin creates a new password.
