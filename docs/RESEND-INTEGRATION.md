# Integrasi Resend

## Konfigurasi

Backend memakai official Resend Node.js SDK. API key hanya dibaca backend dari environment:

```env
RESEND_API_KEY=re_...
EMAIL_FROM="Saku Pintar <noreply@mail.flexbox.web.id>"
EMAIL_REPLY_TO=
APP_BASE_URL=http://127.0.0.1:5173
EMAIL_VERIFICATION_TTL_HOURS=24
PASSWORD_RESET_TTL_MINUTES=30
```

Jangan masukkan `RESEND_API_KEY` ke `VITE_*`, frontend, Git, atau log.

## Alur

- Registrasi membuat `users`, `wallet_accounts`, dan hash token `verify_email` dalam satu transaction.
- Email dikirim lewat `sendVerificationEmail()`.
- Verifikasi atomik mengisi `used_at` dan `users.email_verified_at`.
- Login ditolak sampai email verified.
- Resend token sebelumnya direvoke dan cooldown 60 detik.
- Reset password memakai token hash single-use 30 menit dan menghapus semua session.

## Provider ID

ID message Resend dicatat di structured log sebagai `providerMessageId`. Token mentah dan API key tidak dicatat.

## Lokal

1. Salin `.env.example` menjadi `.env`.
2. Isi PostgreSQL lokal dan `RESEND_API_KEY`.
3. Jalankan `npm run db:migrate`.
4. Jalankan `npm run dev`.
5. Gunakan alamat penerima yang diizinkan Resend bila domain belum terverifikasi.

Tanpa API key valid, backend tetap dapat start hanya untuk `NODE_ENV=test`; pengiriman nyata belum terjadi.

## Troubleshooting

- `RESEND_API_KEY` kosong: email tidak terkirim; cek startup environment.
- Provider rejection: cek domain `mail.flexbox.web.id`, sender, dan Resend Logs.
- Link salah domain: cek `APP_BASE_URL`, bukan `APP_URL` frontend lama.
- Token expired/reused: minta resend; token lama memang ditolak.
