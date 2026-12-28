# QA / Release 1.0.0

## Test yang dijalankan di workspace
- `npm run check`: sintaks server, database adapter, storage, worker, mutex, views, browser JS, Python.
- `npm test`: 5 kelompok pengujian HTTP dan storage.
  1. Konfigurasi gagal aman jika DATABASE_URL, SESSION_SECRET, atau key storage belum lengkap.
  2. Login dan 10 HTTP route admin, CSRF, provider, upload tunggal, batch ZIP campur valid/rusak, CSV mapping, resize WebP, dedup, retry, logo provider, proteksi gambar terpakai, storage read/write, API pagination, 304/ETag, read-only, kredensial salah, rotasi, nonaktif website, revoke, log, peran Editor.
  3. Driver S3 ke endpoint mock yang memverifikasi signature AWS SigV4, upload/download/delete dan penolakan path invalid.
  4. Simulasi restart service dengan job 'running', job recovery, data persisten (SQLite temporary dan volume), health check, akses media dan upload tanpa auth ditolak.
  5. Rate limit API (60 request, kemudian 429), login tanpa CSRF ditolak.
- `npm ls --package-lock-only --depth=0`: struktur lock pg@8.16.3.
- ZIP diverifikasi dengan pemeriksaan CRC dan struktur. Tidak berisi node_modules, ENV produksi, data database, atau Python cache.

## Belum diuji di lingkungan ini
- PostgreSQL server nyata (test lokal menggunakan SQLite dalam mode test yang eksplisit; SQL PostgreSQL dan advisory lock tidak dites pada instance nyata).
- Kredensial bucket S3/Railway produksi; S3 diuji terhadap mock HTTP, bukan provider sungguhan.
- Build Docker Railway / deployment Railway karena tidak ada akses ke project Railway user atau registry instalasi dari workspace ini.
- Rendering/interaksi browser desktop-mobile secara visual karena Chromium lokal tidak tersedia. 10 halaman diuji status HTTP dan server renders; CSS dibuat responsif tetapi perlu verifikasi manual di browser nyata.
- Load test traffic semua website; ukuran RAM, latency dan throughput harus diukur menggunakan dataset dan traffic real.

## Checklist penerimaan di Railway
1. Create project/service dan PostgreSQL baru. Storage S3 private atau persistent volume. Set environment sesuai README. Pastikan health check lulus.
2. Login Owner, cek 10 menu di desktop dan 360/390/768 px; logout, login salah, role Editor.
3. Upload 10 gambar dan satu ZIP >100 gambar. Cek progres, nama otomatis, mapping, thumbnail, status error, waktu proses, ukuran storage.
4. Uji restart saat job berjalan di staging; pastikan tidak ada duplikat game/gambar. Cek konsumsi RAM dan disk temp.
5. Buat dua website, generate key independen, cek API via curl. Cek 401 tanpa key, 429 limit sesuai env, ETag 304. Coba rotate/revoke key A; key B tetap bekerja.
6. Verifikasi bucket tidak dapat diakses secara publik. Tes backup/restore pada staging.
7. Baru lanjutkan integrasi website prediksi. Uji proxy same-origin, cache/CDN, dan seluruh halaman existing tidak mengalami regresi.
