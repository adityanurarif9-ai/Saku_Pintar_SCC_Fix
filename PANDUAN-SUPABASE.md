# Panduan Setup Backend Lokal (PostgreSQL + Resend)

> Catatan: Dokumen ini sebelumnya berisi instruksi Supabase Auth/database. Arsitektur
> aktual memakai **Node.js 22 + Express + PostgreSQL lokal** dengan pengiriman email
> melalui **Resend**. Instruksi Supabase untuk autentikasi/database sudah dihapus.
> Untuk email lihat `docs/RESEND-INTEGRATION.md`, `docs/EMAIL-VERIFICATION.md`, dan
> `docs/PRODUCTION-EMAIL-SETUP.md`.

## 1. Prasyarat

- Node.js 22+
- PostgreSQL 14+ (lokal atau terkelola)
- Akun Resend + domain verified (mis. `mail.flexbox.web.id`) untuk pengiriman nyata

## 2. Konfigurasi lokal

Salin `.env.example` menjadi `.env`, lalu isi:

```dotenv
NODE_ENV=development
PORT=3000
HOST=127.0.0.1
DB_HOST=127.0.0.1
DB_PORT=5432
DB_NAME=saku_pintar
DB_USER=postgres
DB_PASSWORD=...
SESSION_SECRET=...            # string acak panjang; jangan nilai placeholder di produksi
SESSION_TTL=604800
APP_URL=http://127.0.0.1:5173
API_URL=http://127.0.0.1:3000
STORAGE_PATH=./storage
RESEND_API_KEY=re_...         # backend-only; jangan pernah ke VITE_* / frontend
EMAIL_FROM="Saku Pintar <noreply@mail.flexbox.web.id>"
EMAIL_REPLY_TO=
APP_BASE_URL=http://127.0.0.1:5173
EMAIL_VERIFICATION_TTL_HOURS=24
PASSWORD_RESET_TTL_MINUTES=30
```

`.env` diabaikan Git; jangan kirim password/API key lewat chat atau menyimpannya di kode.

## 3. Migrasi database

```bash
npm install
npm run db:migrate   # menerapkan 001..005 (idempoten, aman di DB existing)
npm run dev          # API (3000) + Vite (5173)
```

Migrasi dilacak pada tabel `schema_migrations`. Jangan men-drop tabel.

## 4. Alur autentikasi

- Register → buat `users`, `wallet_accounts`, token `verify_email` (hash SHA-256), plus antrean `email_outbox` dalam satu transaksi.
- Verifikasi email atomik (`used_at`, `email_verified_at`).
- Login ditolak sampai email verified.
- Resend verifikasi: cooldown 60 detik, token lama di-revoke.
- Lupa/reset password: anti-enumeration, token single-use 30 menit, hapus semua session.
- Ganti email: perlu password saat ini, konfirmasi memvoid session.
- Ganti password: perlu password saat ini, sesi lain diakhiri.

## 5. Jadikan akun admin

Daftar akun biasa lalu jalankan terhadap database lokal:

```sql
update users set role='admin' where lower(email)=lower('EMAIL_ADMIN_KAMU')
returning id, email, role;
```

Pastikan tepat satu baris. Keluar lalu masuk kembali agar peran dibaca ulang. Semua akun baru selalu `user`.

## 6. Maintenance saat pembaruan

Admin mengatur **Maintenance** di tab Admin, atau via SQL:

```sql
-- Sebelum pembaruan produksi.
update app_settings
set maintenance = true,
    message = 'Kami sedang memperbarui SakuPintar. Coba lagi sebentar, ya.',
    updated_at = now()
where singleton = true;

-- Setelah pembaruan dan pengecekan selesai.
update app_settings
set maintenance = false, updated_at = now()
where singleton = true;
```

Saat maintenance aktif, pengunjung melihat halaman pembaruan; admin tetap bisa masuk.
Pemeriksaan: `npm run test:maintenance`.

## 7. Pengaturan akun

- Foto avatar JPG/PNG/WebP maksimal 2 MB (dipotong di klien), disimpan privat di `STORAGE_PATH/avatars/<userId>/`.
- Nama/avatar diubah lewat `PUT /api/users/me`; email/peran tidak bisa diubah lewat endpoint itu.
- Peran admin hanya melalui database.

## 8. Verifikasi setelah deploy

1. Daftar dua akun dan satu admin.
2. Pastikan verifikasi email, login, logout, dan reset password berhasil.
3. Masukkan transaksi pada pengguna A; logout; masuk sebagai B → data A tidak muncul.
4. Akun B tidak punya tab Admin; admin melihat daftar akun tanpa akses dompet pengguna lain.
5. Coba pengeluaran melebihi saldo → ditolak tanpa mengubah saldo.

Pemeriksaan: `npm run test:db`, `npm run test:auth`, `npm run test:email`, `npm run test:features`, `npm run test:runtime`, `npm run build`.
