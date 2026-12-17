# Email verifikasi SakuPintar

> Catatan: dokumen ini sebelumnya berisi instruksi template **Supabase Auth**. Arsitektur
> aktual mengirim template langsung dari backend (`backend/src/services/mailer.js`) melalui
> **Resend**. Instruksi Supabase sudah dihapus.

## Bagaimana email dibentuk

- `buildVerificationEmail()` di `backend/src/services/mailer.js` membangun HTML + teks polos.
- HTML memakai tabel dan gaya inline, tombol verifikasi, tautan cadangan, tanpa JavaScript/font eksternal/pelacak.
- Tautan memakai `APP_BASE_URL` + `?verification=1&token=<token-hash-mentah>`.

## Tidak ada langkah dashboard manual

Tidak perlu menempel template di dashboard pihak ketiga. Commit/deploy mengirim template
dari kode. Yang perlu disiapkan hanya konfigurasi Resend (API key + domain verified), lihat
`docs/RESEND-INTEGRATION.md` dan `docs/PRODUCTION-EMAIL-SETUP.md`.

## Alur

1. Register membuat token (hash SHA-256) + baris `email_outbox`.
2. Outbox dikirim via Resend; status disimpan (`sent`/`pending`/`skipped`/`failed`).
3. Tautan verifikasi memanggil `/api/auth/verify-email`, atomik & single-use.
4. Login ditolak sampai `email_verified_at` terisi.

Detail lengkap: `docs/EMAIL-VERIFICATION.md`.
