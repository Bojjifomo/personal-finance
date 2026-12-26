# Saku — Personal Spending & Anti-Impulse Budget Coach

Aplikasi **PWA (Progressive Web App)** self-hosted di **Mac mini** dan dipasang via **Add to Home Screen** di **iPhone**. Fokus 100% pada pelacakan pengeluaran (**spending**) bulanan per pos, analitik grafis interaktif, dan **AI Coach** untuk mengerem pengeluaran impulsif serta menjaga batasan harian.

Struktur pos-pos pengeluaran diadaptasi langsung dari template budgeting (`Needs` & `Wants` + status progress traffic-light `<70%` hijau, `70–99%` kuning, `≥100%` merah + countdown gajian).

## Fitur Utama

- **Ringkasan & Pos-Pos Pengeluaran**: Hero gauge bulanan, countdown hari gajian, **Batas Aman / Hari (Safe-to-Spend)**, indikator pace vs hari berjalan, dan progress bar tiap pos (`Needs` vs `Wants`).
- **Catat Cepat + Scan Foto Struk / Screenshot QRIS**: Bottom sheet satu tangan dengan tombol **Foto / Galeri** untuk scan struk belanja, m-BCA, GoPay, atau QRIS. Otomatis membaca nominal, merchant, tanggal, akun, dan menebak pos kategorinya — didukung **Apple Vision OCR bawaan Mac mini (offline, gratis)** serta **Gemini / OpenAI / Ollama Vision**.
- **2 Pilihan Kategori (Dual-Pos)**: Bisa pilih 1 pos (super cepat) atau **2 pos sekaligus** (mode **Tag ke-2** atau **Bagi Nominal / Split** antar 2 pos tanpa double-counting di total budget).
- **Analisa Keterangan Otomatis**:
  - Saran kategori real-time saat mengetik keterangan (belajar dari riwayat transaksimu + kamus merchant Indonesia + deteksi 2 kategori & pemicu impulsif).
  - **Audit Kesesuaian Kategori** di tab Analitik: otomatis mendeteksi transaksi yang keterangannya kurang pas dengan posnya + tombol 1-tap *Pindahkan* atau *Jadikan Pos ke-2*, plus daftar kata kunci/merchant paling boros.
- **Analitik Grafis Interaktif**:
  - Kurva **Burn-Down / Kecepatan Spending** (aktual kumulatif vs garis batas ideal harian)
  - **Distribusi Donut** per pos, **Tren 6 Bulan**, **Alokasi vs Realisasi** per pos
  - **Pola Hari (Weekday vs Weekend), Jam Rawan (Late Night), Pemicu Impulsif, Bocor Halus (Latte Factor), & Analisa Keterangan**
- **AI Coach & Simulator "Boleh Beli Nggak?"**:
  - Skor Disiplin (0–100), batas konkret minggu ini, temuan spesifik angka Rupiah, dan langkah anti-impulsif.
  - Bekerja **hybrid**: **Local Behavioral Engine** (selalu aktif offline/gratis) + opsi **Ollama lokal di Mac mini** (100% privat), **Gemini API**, atau **OpenAI API**.
  - Simulator pra-belanja: cek berapa hari jatah budget yang termakan & verdict (`Aman` / `Pikir 24 Jam` / `Tahan Dulu!`) sebelum checkout.
- **Impor / Ekspor CSV & Apple Shortcuts**: Mendukung impor langsung dari CSV tab `Spending` Google Sheet + endpoint `POST /api/quick-add` untuk iPhone Back Tap / Action Button.
- **Zero External DB**: Menggunakan SQLite bawaan Node 22 (`node:sqlite` mode WAL) dengan auto-migrasi aman — 1 proses, 1 file database (`data/saku.db`).

## Quick Start

```bash
# 1. Install & build
npm install
npm run build

# 2. Jalankan lokal
npm start
# -> http://127.0.0.1:3456

# 3. Setup permanen di Mac mini (LaunchAgent + Tailscale HTTPS untuk iPhone)
npm run macmini:setup
```

Baca panduan lengkap Mac mini → iPhone (Tailscale HTTPS, Always-On, Apple Shortcuts, Ollama, iCloud Backup) di [`docs/MACMINI_IPHONE_SETUP.md`](./docs/MACMINI_IPHONE_SETUP.md).

## CLI, Harness & Operational Tools

```bash
# Cek status LaunchAgent, HTTP API, SQLite, Tailscale & Ollama
npm run macmini:status

# Update ke versi terbaru: backup, ambil, build, restart, lalu cek versi yang jalan
npm run update

# Backup aman SQLite (atomic WAL-safe, rotasi 30 file)
npm run backup

# Catat, analisa keterangan, scan struk, & ekspor audit Markdown dari terminal Mac mini
npm run saku -- summary 2026-12
npm run saku -- audit 2026-12 --markdown
npm run saku -- categorize "Makan siang nasi padang & es kopi susu Fore"
npm run saku -- scan ~/Desktop/struk-qris.jpg
npm run saku -- add 100000 Food "Makan siang & kopi" --secondary=Coffee --split=35000

# Impor CSV dari Google Sheet tab Spending
npm run import:csv -- ~/Downloads/Spending.csv

# Jalankan automated tests & Categorizer/OCR Evaluation Harness
npm test
npm run eval
```

## Backlog harian (lapor error)

Buka **Atur Pos & Setup → Backlog hari ini**, tulis masalahnya, tap **Salin laporan**, lalu tempel ke Claude. Dari terminal Mac mini: `npm run saku -- backlog`.

- Berisi urutan kegiatan, penyebab error (file dan baris), hasil impor statement, versi server dan app, serta kondisi data dalam angka jumlah.
- Tidak berisi nama merchant, nominal, nomor rekening, PIN, atau password. Teks statement hanya muncul sebagai pola: `A` = kata, `9` = angka. Isi catatan ikut apa adanya.
- Terhapus otomatis setiap ganti hari, maksimal 500 baris.
- Lokasi `index-xxxx.js:baris:kolom` berasal dari bundle. Untuk mencari baris aslinya, checkout commit di laporan lalu jalankan `npx vite build --sourcemap hidden --outDir /tmp/saku-map`.

## Project Skills

Repo ini menyertakan 2 specialized skills di `.agents/skills/`:
- [`spending-monthly-audit`](.agents/skills/spending-monthly-audit/SKILL.md) — Audit mendalam database pengeluaran bulanan (`data/saku.db`), pola impulsif, bocor halus, dan rekomendasi realokasi pos.
- [`macmini-pwa-ops`](.agents/skills/macmini-pwa-ops/SKILL.md) — Operasi, diagnosis, update, backup SQLite, Tailscale Serve HTTPS, dan troubleshooting iPhone PWA di Mac mini.
