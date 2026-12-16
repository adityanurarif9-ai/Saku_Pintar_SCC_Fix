# Production Email Setup — Coolify

Set environment backend berikut di Coolify:

```env
NODE_ENV=production
RESEND_API_KEY=re_...
EMAIL_FROM="Saku Pintar <noreply@mail.flexbox.web.id>"
EMAIL_REPLY_TO=support@DOMAIN-PRODUKSI
APP_BASE_URL=https://DOMAIN-PRODUKSI
EMAIL_VERIFICATION_TTL_HOURS=24
PASSWORD_RESET_TTL_MINUTES=30
```

Jangan set key ini pada frontend service. Backend perlu outbound HTTPS port 443. `mail.flexbox.web.id` harus verified di Resend dan DNS SPF/DKIM/DMARC mengikuti instruksi Resend.

## Deploy checklist

1. Set production PostgreSQL connection.
2. Set `APP_BASE_URL` ke URL HTTPS canonical.
3. Set CORS origin ke frontend production.
4. Jalankan migration `npm run db:migrate` terhadap DB production melalui maintenance window.
5. Cek `GET /api/health`.
6. Buat akun test dan cek Resend Logs serta inbox Gmail.
7. Uji verification, expired/reused token, forgot password, reset, dan session revocation.
8. Matikan maintenance setelah verifikasi selesai.

Tidak ada deployment otomatis dari repository ini.

## Jika gagal

- 401/403 Resend: validasi API key dan domain sender.
- 422 sender: pastikan `EMAIL_FROM` memakai domain verified.
- Email tidak masuk: cek Resend Logs, SPF/DKIM/DMARC, spam, dan recipient suppression.
- Link localhost: perbaiki `APP_BASE_URL`, lalu kirim token baru.
