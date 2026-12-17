# Email Verification dan Password Reset

## Database

Migration `004_email_delivery.sql` menambah metadata pengiriman email (`provider_message_id`, `delivery_status`); constraint ditambahkan dengan guard sehingga aman dijalankan ulang. Migration `005_email_outbox.sql` memperbaiki constraint `kind` (menambah `change_email`) dan membuat tabel `email_outbox` untuk antrean transaksional.

Semua migration aman di database existing maupun baru dan tidak menghapus data keuangan. Lacak lewat `schema_migrations`.

Token disimpan sebagai SHA-256 hash (`auth_tokens.token_hash`). Token mentah hanya hidup selama request pengiriman email dan tidak pernah dicatat di log/database.

## Verification

- Register membuat token 32-byte cryptographically secure (`crypto.randomBytes(32).toString('base64url')`).
- TTL default 24 jam.
- Consumption atomik: `UPDATE ... WHERE used_at IS NULL AND expires_at > now()`.
- Token reused dan expired ditolak (`invalid_token`).
- Resend merevoke token active sebelumnya.
- Cooldown resend server-side 60 detik (429).
- Email ditulis ke `email_outbox` dalam transaksi yang sama dengan token; tetap terkirim walau provider sempat down.

## Reset

- Forgot password selalu memberi response anti-enumeration (message sama untuk email ada/tidak).
- Cooldown 60 detik + `FOR UPDATE` mencegah duplikasi.
- Token default 30 menit, single-use.
- Reset mengganti bcrypt password dan menghapus semua session user (session revocation).
- Email konfirmasi perubahan password dikirim melalui outbox setelah reset.

## Ganti email

- Memerlukan password saat ini (re-autentikasi).
- Token `change_email` disimpan sebagai hash, single-use, TTL 24 jam.
- Konfirmasi memeriksa bentrok email dan memvoid semua session.

## Status pengiriman

`email_outbox.status` / `auth_tokens.delivery_status`: `pending`, `sent`, `failed`, `skipped`.
Klien tidak diberi tahu "terkirim" jika provider menolak; respons register memakai field `emailDelivery`.

## Frontend

- URL `/?verification=1&token=...` menampilkan loading, sukses, gagal, atau token kedaluwarsa.
- URL `/?recovery=1&token=...` menampilkan form reset.
- URL `/?email-change=1&token=...` menampilkan status konfirmasi email.
- Login menampilkan error bila email belum verified (`email_not_confirmed`).
- Tombol resend memakai endpoint `/api/auth/resend-verification`.
- Token dihapus dari URL setelah dibaca (history.replaceState).
