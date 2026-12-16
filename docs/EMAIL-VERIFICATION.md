# Email Verification dan Password Reset

## Database

Migration `004_email_delivery.sql` menambah metadata pengiriman email. Migration aman dijalankan berulang dan tidak menghapus data keuangan.

Token disimpan sebagai SHA-256 hash. Token mentah hanya hidup selama request pengiriman email.

## Verification

- Register membuat token 32-byte cryptographically secure.
- TTL default 24 jam.
- Consumption atomik: `UPDATE ... WHERE used_at IS NULL AND expires_at > now()`.
- Token reused dan expired ditolak.
- Resend merevoke token active sebelumnya.
- Cooldown resend server-side 60 detik.

## Reset

- Forgot password selalu memberi response anti-enumeration.
- Token default 30 menit, single-use.
- Reset mengganti bcrypt password dan menghapus semua session user.
- Email konfirmasi perubahan password dikirim setelah reset.

## Frontend

- URL `/?verification=1&token=...` menampilkan loading, sukses, atau error.
- URL `/?recovery=1&token=...` menampilkan reset form.
- Login menampilkan error bila email belum verified.
- Tombol resend memakai endpoint `/api/auth/resend-verification`.
