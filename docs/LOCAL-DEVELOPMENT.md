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
npm run dev
```

- Frontend: http://127.0.0.1:5173
- Backend: http://127.0.0.1:3000
- Health: http://127.0.0.1:3000/api/health

Vite proxies `/api` to backend. Browser never connects to PostgreSQL.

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
