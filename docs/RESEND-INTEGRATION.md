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
RESEND_TIMEOUT_MS=10000
```

Jangan masukkan `RESEND_API_KEY` ke `VITE_*`, frontend, Git, atau log.

### Penjelasan variabel

| Variabel | Fungsi | Default |
| --- | --- | --- |
| `RESEND_API_KEY` | Kunci API backend Resend (wajib di produksi). | – |
| `EMAIL_FROM` | Alamat pengirim, harus pada domain verified. | `Saku Pintar <noreply@mail.flexbox.web.id>` |
| `EMAIL_REPLY_TO` | Opsional, reply-to. | kosong |
| `APP_BASE_URL` | URL publik untuk membangun tautan verifikasi/reset. | `http://127.0.0.1:5173` |
| `EMAIL_VERIFICATION_TTL_HOURS` | Umur tautan verifikasi & ganti email. | `24` |
| `PASSWORD_RESET_TTL_MINUTES` | Umur tautan reset password. | `30` |
| `RESEND_TIMEOUT_MS` | Batas waktu panggilan ke Resend. | `10000` |

`EMAIL_FROM` memakai domain `mail.flexbox.web.id`, yang harus sudah verified di Resend (SPF/DKIM/DMARC sesuai instruksi Resend).

## Arsitektur: Transactional Outbox

Email tidak dikirim langsung di dalam transaksi database. Sebaliknya, back-end memakai **outbox** table `email_outbox`:

1. Registrasi / resend / forgot-password / change-email / reset / change-password menulis token (`auth_tokens`) **dan** baris outbox (`email_outbox`) dalam **satu transaksi**.
2. Setelah commit, satu baris outbox dicoba dikirim langsung (`flushOutboxRow`).
3. Jika provider gagal, baris tetap `pending` dengan jadwal retry (exponential backoff via `next_attempt_at`). Worker latar belakang (`startOutboxWorker`) mengirim ulang tiap `EMAIL_OUTBOX_INTERVAL_MS`.
4. Status akhir tercatat di `email_outbox.status` dan padanan `auth_tokens.delivery_status`, `provider_message_id`.

Konsekuensi penting:
- Provider outage tidak pernah kehilangan link verifikasi/reset dan tidak membuat akun terlanjur tidak bisa dipakai.
- Klien **tidak pernah** diberitahu "email terkirim" jika Resend menolak; respons register mengembalikan `emailDelivery: sent|pending|skipped`.
- Pengiriman ulang memakai `Idempotency-Key` (`outbox-<id>`) sehingga retry tidak menciptakan duplikat di Resend.

### Alur pengakuan status
- `sent` — Resend menerima (ada `provider_message_id`).
- `pending` — provider gagal sementara; akan di-retry.
- `failed` — retry habis (`EMAIL_OUTBOX_MAX_ATTEMPTS`); perlu intervensi.
- `skipped` — provider belum dikonfigurasi (`RESEND_API_KEY` kosong/placeholder).

### Pengaturan worker (opsional)
| Variabel | Fungsi | Default |
| --- | --- | --- |
| `EMAIL_OUTBOX_INTERVAL_MS` | Interval worker retry. | `60000` |
| `EMAIL_OUTBOX_BATCH` | Batas baris per tick. | `20` |
| `EMAIL_OUTBOX_MAX_ATTEMPTS` | Batas retry sebelum `failed`. | `8` |
| `EMAIL_OUTBOX_BACKOFF_MS` | Basis backoff (30s → 60s → …). | `30000` |

## Email yang dikirim

`backend/src/services/mailer.js` mengekspor builder murni (render terpisah dari kirim) dan `deliver()`:

- `buildVerificationEmail` — verifikasi pendaftaran (`?verification=1&token=…`).
- `buildWelcomeEmail` — sambutan.
- `buildPasswordResetEmail` — reset password (`?recovery=1&token=…`).
- `buildPasswordChangedEmail` — notifikasi password berubah.
- `buildEmailChangeEmail` — konfirmasi email baru (`?email-change=1&token=…`).

`deliver()` membungkus `resend.emails.send` dengan timeout, menangkap penolakan provider (`error.name`, `statusCode`) dan kegagalan jaringan, lalu mengembalikan hasil terstruktur `{ delivered, reason?, statusCode?, providerMessageId? }`. Tidak pernah melempar untuk masalah provider; tidak pernah mencatat API key atau token mentah.

## Provider ID & logging

ID message Resend dicatat di structured log sebagai `providerMessageId` dan disimpan ke `email_outbox.provider_message_id` / `auth_tokens.provider_message_id`. Token mentah dan API key tidak dicatat.

## Alur per endpoint

- Registrasi membuat `users`, `wallet_accounts`, token `verify_email` (hash), plus outbox verifikasi + welcome dalam satu transaksi.
- Verifikasi atomik (`UPDATE ... WHERE used_at IS NULL AND expires_at > clock_timestamp()`) mengisi `used_at` dan `users.email_verified_at`.
- Login ditolak sampai email verified.
- Resend token sebelumnya di-revoke dan cooldown 60 detik server-side.
- Reset password memakai token hash single-use 30 menit dan menghapus semua session.
- Ganti email memerlukan password saat ini; konfirmasi memvoid semua session.

## Lokal

1. Salin `.env.example` menjadi `.env`.
2. Isi PostgreSQL lokal dan `RESEND_API_KEY` (atau biarkan placeholder untuk `skipped`).
3. Jalankan `npm run db:migrate` (menerapkan `001`–`005`).
4. Jalankan `npm run dev`.
5. Gunakan alamat penerima yang diizinkan Resend bila domain belum terverifikasi.

Tanpa API key valid, backend tetap dapat start dan email berstatus `skipped`; pengiriman nyata belum terjadi.

## Troubleshooting

- `RESEND_API_KEY` kosong/placeholder: email `skipped`; cek startup environment.
- Provider rejection: cek domain `mail.flexbox.web.id`, `EMAIL_FROM`, dan Resend Logs (`statusCode` di log).
- Link salah domain: cek `APP_BASE_URL` (bukan `APP_URL` frontend lama).
- Token expired/reused: minta resend; token lama memang ditolak.
- `email_outbox` menumpuk `pending`: worker mungkin mati atau API key salah; cek log `Email outbox worker tick gagal`.
