# Production Email Setup — Coolify / Node.js + PostgreSQL

Set environment backend berikut di Coolify (service backend saja):

```env
NODE_ENV=production
RESEND_API_KEY=re_...
# Dedicated secret. Keep stable across SESSION_SECRET rotations.
EMAIL_TOKEN_KEY=<random-secret-at-least-32-chars>
EMAIL_FROM="Saku Pintar <noreply@mail.flexbox.web.id>"
EMAIL_REPLY_TO=support@DOMAIN-PRODUKSI
APP_BASE_URL=https://DOMAIN-PRODUKSI
EMAIL_VERIFICATION_TTL_HOURS=24
PASSWORD_RESET_TTL_MINUTES=30
RESEND_TIMEOUT_MS=10000
```

Jangan set `RESEND_API_KEY` pada frontend service. Backend perlu outbound HTTPS port 443. Domain `mail.flexbox.web.id` harus verified di Resend dan DNS SPF/DKIM/DMARC mengikuti instruksi Resend.

## Prasyarat domain

1. Tambahkan domain `mail.flexbox.web.id` di Resend → Domains.
2. Salin record DNS (SPF, DKIM, DMARC) ke DNS; tunggu verified.
3. `EMAIL_FROM` harus memakai alamat pada domain verified.
4. Pastikan akun penerima tidak kena suppression list.

## Deploy checklist

1. Set production PostgreSQL connection (DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASSWORD).
2. Set `APP_BASE_URL` ke URL HTTPS canonical.
3. Set CORS origin ke frontend production.
4. Jalankan migration `npm run db:migrate` terhadap DB production (aman di DB existing; menerapkan `005_email_outbox.sql` dan `006_email_delivery_hardening.sql`).
5. Cek `GET /api/health`.
6. Buat akun test dan cek Resend Logs serta inbox Gmail.
7. Uji verification, expired/reused token, forgot password, reset, dan session revocation.
8. Matikan maintenance setelah verifikasi selesai.

Tidak ada deployment otomatis dari repository ini.

## Blocker yang harus diverifikasi manual

Bagian berikut **tidak dapat diverifikasi otomatis** dari lingkungan pengembangan bila credential belum tersedia:

- Kesiapan `RESEND_API_KEY` produksi (nilai valid, bukan placeholder).
- Status domain `mail.flexbox.web.id` verified di Resend.
- Penerimaan email sungguhan di Gmail (inbox/spam).
- Klik tautan verifikasi/reset dari email nyata.

Jika salah satu belum tersedia, selesaikan dulu semua bagian lain; dokumentasikan blocker. Jangan mengklaim email terkirim tanpa bukti Resend Logs / provider message id.

## Jika gagal

- 401/403 Resend: validasi API key dan domain sender (`statusCode` ada di log).
- 422 sender: pastikan `EMAIL_FROM` memakai domain verified.
- Email tidak masuk: cek Resend Logs, SPF/DKIM/DMARC, spam, dan recipient suppression.
- Link localhost: perbaiki `APP_BASE_URL`, lalu kirim token baru.
- Outbox `pending` menumpuk: cek log worker (`Email outbox worker tick gagal`), API key, dan konektivitas outbound.
