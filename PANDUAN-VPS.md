# SakuPintar di VPS dengan PostgreSQL

Versi ini memakai Express + PostgreSQL dan API `/api` pada domain yang sama. Supabase tidak diperlukan. Tampilan, rekap Excel, navbar glass, statistik, dan celengan tetap tersedia. `supabase/` dan panduan Supabase lama hanya referensi versi sebelumnya.

## Akun dan data lama

Gunakan `sakupintar-data-PRIVATE.json` dari ZIP backup 16 Desember 2026. Jangan menyalinnya ke repo, direktori `public/`, atau direktori yang dilayani web.

Importer mempertahankan ID akun, email, role admin, hash password, konfirmasi email, waktu asli, saldo, ID/nominal/tanggal/catatan transaksi, dan tabungan. Bcrypt akun lama tetap dapat dipakai. Password baru memakai scrypt. Sesi login Supabase lama tidak diimpor; setiap pengguna masuk ulang dengan email/passwordnya. Token reset/sesi lama sengaja tidak dipakai kembali.

Backup tersebut memuat 15 akun/profil/saldo, 15 transaksi (10 pemasukan, 5 pengeluaran), 3 target tabungan, dan 1 pengaturan aplikasi. Saldo total Rp80.648.500, pemasukan Rp80.750.000, pengeluaran Rp101.500. Nilai ini adalah data snapshot, bukan hasil perhitungan ulang/penyesuaian saldo oleh importer.

Import berlangsung dalam satu transaksi: validasi jumlah dan nominal, relasi pemilik, lalu perbandingan **setiap kolom** hasil restore dengan snapshot sebelum commit. Jika tujuan sudah berisi akun/transaksi/tabungan, backup rusak, atau backup yang sama pernah masuk, proses berhenti tanpa menimpa data. Jangan menghapus tabel/volume untuk mengatasi penolakan; gunakan database tujuan baru.

`avatar_path` lama tetap disimpan. Dua gambar avatar asli belum ikut backup; sementara tampil avatar bawaan. Pengguna dapat mengunggah ulang foto. Foto baru disimpan privat di volume `saku-avatars`, terpisah dari database.

## Pemasangan pertama dengan Docker Compose

Memerlukan VPS Linux dengan Docker Engine + Compose v2, reverse proxy HTTPS (misalnya Coolify/Nginx), dan DNS domain tujuan ke VPS. Docker Desktop tidak diperlukan di VPS. Jalankan dari direktori kode ini. Contoh berikut memakai shell Linux.

1. Simpan kode dan backup asli secara terpisah. Jangan mematikan Supabase atau menghapus backup sebelum versi VPS lulus verifikasi.
2. Salin `.env.example` ke `.env`, batasi `chmod 600 .env`, lalu isi dua password acak berbeda (masing-masing minimal 24 karakter; `openssl rand -hex 32`). Isi `APP_URL` dengan URL **HTTPS utama yang benar** tanpa subpath. Ini satu-satunya sumber domain tautan email; nilai dari browser diabaikan.
3. Isi SMTP bila ingin daftar/verifikasi, lupa password, dan ubah email. `SMTP_FROM` harus alamat pengirim domain yang sudah diverifikasi oleh penyedia SMTP. Port 465 memakai `SMTP_SECURE=true`; port 587 memakai `false` + STARTTLS. Login akun lama dan data dompet tidak bergantung pada SMTP. Bila SMTP belum ada, fitur email menampilkan kegagalan yang jelas.
4. Build dan siapkan database:

```sh
docker compose build
docker compose up -d postgres
docker compose run --rm setup
```

Setup membuat schema `saku` tanpa menghapus data. Server aplikasi memakai role `saku_app` yang tidak memiliki hak superuser, membuat database, atau membuat role. Hanya setup memakai kredensial admin database.

5. Ekstrak JSON backup ke direktori privat di luar repo, misalnya `/srv/saku-backup`. **Jangan jalankan aplikasi publik sebelum import selesai**, agar belum ada pendaftaran atau transaksi baru.

```sh
docker compose run --rm --no-deps \
  -v /srv/saku-backup:/backup:ro app \
  node scripts/import-backup.mjs /backup/sakupintar-data-PRIVATE.json
```

Periksa keluaran `Import dan verifikasi berhasil`, jumlah baris, serta nominal. Importer tidak membutuhkan SQL `sakupintar_restore` dari paket sebelumnya; gunakan JSON aslinya. SQL portabel sebelumnya tetap berguna sebagai arsip pemulihan terpisah.

6. Nyalakan aplikasi:

```sh
docker compose up -d app
docker compose ps
curl --fail http://127.0.0.1:3100/api/health
```

7. Arahkan reverse proxy HTTPS ke `127.0.0.1:3100`. Port PostgreSQL tidak dipublikasikan. Jangan mengekspos port aplikasi ini langsung ke internet tanpa HTTPS. `TRUST_PROXY_HOPS=1` sesuai satu reverse proxy; sesuaikan secara eksplisit jika topologi berbeda.
8. Setelah masuk dengan akun admin lama, cek daftar 15 akun; masuk juga memakai akun biasa dan cocokkan saldo, riwayat, serta 3 tabungan dengan pemiliknya. Uji satu pemasukan/pengeluaran kecil yang benar, simpan foto, lalu reload. Uji email memakai SMTP yang telah diisi. Jangan mengarang transaksi keuangan pada data asli untuk pengujian.

## Coolify

Gunakan build Compose dari `compose.yaml` di cabang versi VPS, isi semua environment yang diperlukan, dan arahkan domain HTTPS hanya ke service `app` port 3000. Service `postgres` tetap internal. Named volume `saku-db` dan `saku-avatars` harus tetap dipertahankan pada redeploy. Petunjuk import sama: jalankan importer sebelum membuka layanan bagi pengguna. Jangan mengganti nama proyek Compose/resource setelah data masuk tanpa memetakan kembali volume lama.

## Backup sebelum pembaruan

Aktifkan maintenance melalui admin, simpan dump database dan arsip avatar **sebelum** redeploy. Jangan menjalankan `docker compose down -v` atau menghapus volume/database lama. Contoh backup lokal di VPS:

```sh
mkdir -p backups
chmod 700 backups
docker compose exec -T postgres pg_dump -U postgres -d sakupintar -Fc -f /tmp/sakupintar-before-update.dump
docker compose cp postgres:/tmp/sakupintar-before-update.dump ./backups/sakupintar-before-update.dump
docker compose exec -T app tar -czf /tmp/sakupintar-avatars-before-update.tar.gz -C /app/.local-data avatars
docker compose cp app:/tmp/sakupintar-avatars-before-update.tar.gz ./backups/sakupintar-avatars-before-update.tar.gz
chmod 600 backups/*
```

Gunakan nama bertanggal agar tidak menimpa backup sebelumnya. Simpan salinan terenkripsi di lokasi privat lain dan uji restore ke database terpisah. Dump memuat sesi dan hash password sehingga perlu perlakuan privat. Bila sudah ada VPS berisi data lebih baru, dump itu menjadi sumber utama; **jangan** menimpa dengan snapshot 16 Desember.

Setelah backup, build dan redeploy aplikasi dengan volume yang sama, cek health/login/transaksi/foto, lalu matikan maintenance. Jika rilis gagal, jalankan image kode sebelumnya dengan volume yang sama; jangan menginisialisasi ulang database. Tidak ada perubahan database produksi yang dijalankan oleh pekerjaan lokal ini.

## Menjalankan tanpa Docker

Gunakan Node.js 24 LTS dan PostgreSQL 17/18. Buat database baru; isi `DATABASE_URL` atau `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`. Untuk database remote gunakan TLS tervalidasi; jangan mengatur `rejectUnauthorized=false`.

`npm ci`, `npm run db:init` memakai pemilik database. Bila mengisi `APP_DB_USER`/`APP_DB_PASSWORD`, setup membuat role runtime terbatas. Kemudian ganti koneksi ke role runtime, jalankan `npm run db:import -- /lokasi-privat/sakupintar-data-PRIVATE.json`, `npm run build`, lalu `NODE_ENV=production APP_URL=https://domain-kamu npm start` di bawah service manager. Jangan menyediakan environment admin database kepada proses server setelah setup selesai.

Untuk pengembangan: API memakai `APP_URL=http://localhost:5173 PORT=3000 npm start`, Vite memakai `npm run dev -- --host localhost`. Vite mem-proxy `/api`; gunakan hostname localhost yang sama agar pemeriksaan Origin cocok. API tidak membuka CORS untuk domain lain.

## Keamanan dan pemeriksaan

- Sesi berupa token acak dalam cookie HttpOnly/SameSite Strict/Secure pada produksi; database hanya menyimpan hash token. Tidak ada kredensial layanan di bundle browser.
- Semua perubahan memerlukan Origin domain aplikasi dan header khusus. Kepemilikan/role diperiksa di server, bukan dari ID/role request.
- Pengeluaran/transfer mengunci saldo per akun dan berjalan atomik. Pengaturan maintenance berkoordinasi dengan commit dompet.
- Reset password: tautan berlaku 1 jam, hanya sekali, token disimpan sebagai hash, dan semua sesi dicabut setelah berhasil. Ubah email memerlukan password saat ini **dan konfirmasi email lama serta baru**.
- Foto maksimal 2 MB setelah diproses browser, validasi JPEG/PNG/WebP asli, batas 20 megapiksel, encode ulang JPEG 256px tanpa metadata, dan akses hanya pemilik.
- Data API/foto tidak masuk cache service worker. Logout mengakhiri sesi perangkat tersebut.
- Secara berkala bersihkan baris kedaluwarsa di `saku.sessions`, `saku.auth_tokens`, `saku.email_changes`, dan `saku.rate_limits`. Simpan data kas tetap utuh.

Pengujian: `npm run test:vps`, `npm run test:features`, `npm run test:statistics`, `npm run test:auth`, `npm run build`. Untuk uji salinan backup asli: set `SAKU_BACKUP_VERIFY_PATH` ke JSON privat lalu `npm run test:vps`. Pengujian memakai PostgreSQL lokal sementara PGlite dan mailer simulasi, tidak menghubungi database asli dan tidak mengirim email sungguhan. Uji container Linux/PostgreSQL server, DNS/HTTPS, dan pengiriman SMTP tetap harus dilakukan pada staging/VPS sebelum cutover.

`npm audit --omit=dev` bersih saat pemeriksaan. Ada advisori pada dependensi alat ExcelJS lama di lingkungan build/test; runtime server tidak memasangnya. Browser memakai bundle ExcelJS untuk **menulis** ekspor dan tidak mengekstrak arsip unggahan Excel di server.
