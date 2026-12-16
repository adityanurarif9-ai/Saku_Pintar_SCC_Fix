# Local development

## Requirements

- Node.js 22
- Lerd PostgreSQL 16 service
- Database `saku_pintar`

## Start PostgreSQL

```bash
# Lerd dashboard/service must show postgres running
```

Lerd connection defaults: `127.0.0.1:5432`, user `postgres`, password `lerd`.
Set local values in `.env`; never commit `.env`.

## Install and migrate

```bash
npm install
npm run db:migrate
```

`npm run db:migrate` uses migration tracking. Existing database can be inspected with `npm run db:status`.

## Run

```bash
npm run db:status
npm run db:migrate
npm run dev
```

- Frontend: http://127.0.0.1:5173
- Backend: http://127.0.0.1:3000
- Health: http://127.0.0.1:3000/api/health

`npm run dev` starts both processes through `dev:backend` and `dev:frontend`. Vite uses `--strictPort`; it fails instead of silently moving to port 5174. Vite proxies `/api` to backend. Browser never connects to PostgreSQL.

Run one side only:

```bash
npm run dev:backend
npm run dev:frontend
```

If a port is occupied, inspect first:

```bash
lsof -nP -iTCP:3000 -sTCP:LISTEN
lsof -nP -iTCP:5173 -sTCP:LISTEN
```

Stop only known SakuPintar PIDs. Do not kill unrelated processes.

### Password reset development sink

Without `MAIL_PROVIDER`, reset messages are written to `storage/mail/outbox.jsonl`. This is a local testing sink, not email delivery. Read it during development; never expose it publicly. Reset tokens are single-use, hashed in `auth_tokens`, expire after 30 minutes, and revoke existing sessions.

### Service worker

Production registers versioned `dist/sw.js`. Vite development unregisters old workers automatically. If stale UI remains, DevTools → Application → Service Workers → **Unregister**, then Application → Storage → **Clear site data**, reload.

### Runtime test

```bash
npm run test:runtime
```

Test requires PostgreSQL and proves backend persists through repeated health requests.

## Admin bootstrap

Not yet exposed. Promote first account only through a controlled PostgreSQL operator action:

```sql
UPDATE users SET role = 'admin' WHERE lower(email) = lower('admin@example.com');
```

Do not expose role changes in frontend.

## Tests

```bash
npm run build
npm run test:features
```

Integration tests require PostgreSQL 16 and a dedicated test database.
