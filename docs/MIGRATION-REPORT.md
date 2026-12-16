# Saku Pintar migration report

## Status

Phase 0 audit and initial backend/database foundation completed. Full migration is not complete.

## Completed

- PostgreSQL 16 database `saku_pintar` created through Lerd PostgreSQL service.
- Migration schema added under `database/migrations/001_init.sql`.
- Express backend added under `backend/src/`.
- PostgreSQL pool and transaction helper added.
- Session-backed register, login, logout, `me`, health, wallet summary, income, and expense API added.
- Wallet mutations use PostgreSQL transaction and `FOR UPDATE` wallet locking.
- Idempotency key column and unique constraint added.
- Vite `/api` proxy added.
- Supabase package removed from `package.json` and lockfile.
- Frontend wallet/auth baseline switched toward local API.
- Production build passes.

## Not completed

- Savings, budgets, statistics, admin API, maintenance API, notifications.
- Email verification, reset password, change password, change email.
- Secure avatar upload/local private file serving.
- CSRF protection and complete security middleware.
- Admin CLI.
- Full frontend replacement. Some legacy modules still need conversion.
- Data import from Supabase. No external Supabase credentials/data export available.
- Integration and E2E test suite.

## Validation

- `GET /api/health`: passed against local PostgreSQL.
- Register/login/session/wallet income smoke flow: passed.
- `npm run build`: passed.
- Existing feature tests were not a migration acceptance suite.

## Known blockers

Do not claim acceptance complete until unfinished API modules, frontend modules, auth recovery, storage, tests, and security gates are implemented.
