# Saku — Personal Spending & Anti-Impulse Budget Coach

Aplikasi **PWA (Progressive Web App)** self-hosted di **Mac mini** dan dipasang via **Add to Home Screen** di **iPhone**. Fokus 100% pada pelacakan pengeluaran (**spending**) bulanan per pos, analitik grafis interaktif, dan **AI Coach** untuk mengerem pengeluaran impulsif serta menjaga batasan harian.

Struktur pos-pos pengeluaran diadaptasi langsung dari template budgeting (`Needs` & `Wants` + status progress traffic-light `<70%` hijau, `70–99%` kuning, `≥100%` merah + countdown gajian).

## Fitur Utama

- **Ringkasan & Pos-Pos Pengeluaran**: Hero gauge bulanan, countdown hari gajian, **Batas Aman / Hari (Safe-to-Spend)**, indikator pace vs hari berjalan, dan progress bar tiap pos (`Needs` vs `Wants`).
- **Catat Cepat (< 5 Detik di iPhone)**: Bottom sheet satu tangan dengan numeric keypad, chip nominal cepat, **live preview dampak budget sebelum simpan**, dan tag `Terencana` vs `Impulsif` + pemicu emosi.
- **Analitik Grafis Interaktif**:
  - Kurva **Burn-Down / Kecepatan Spending** (aktual kumulatif vs garis batas ideal harian)
  - **Distribusi Donut** per pos
  - **Tren 6 Bulan** (total spending vs porsi impulsif vs budget)
  - **Alokasi vs Realisasi** per pos
  - **Pola Hari (Weekday vs Weekend), Jam Rawan (Late Night), Pemicu Impulsif, & Bocor Halus (Latte Factor)**
- **AI Coach & Simulator "Boleh Beli Nggak?"**:
  - Skor Disiplin (0–100), batas konkret minggu ini, temuan spesifik angka Rupiah, dan langkah anti-impulsif.
  - Bekerja **hybrid**: **Local Behavioral Engine** (selalu aktif offline/gratis) + opsi **Ollama lokal di Mac mini** (100% privat), **Gemini API**, atau **OpenAI API**.
  - Simulator pra-belanja: cek berapa hari jatah budget yang termakan & verdict (`Aman` / `Pikir 24 Jam` / `Tahan Dulu!`) sebelum checkout.
- **Impor / Ekspor CSV & Apple Shortcuts**: Mendukung impor langsung dari CSV tab `Spending` Google Sheet + endpoint `POST /api/quick-add` untuk iPhone Back Tap / Action Button.
- **Zero External DB**: Menggunakan SQLite bawaan Node 22 (`node:sqlite` mode WAL) — 1 proses, 1 file database (`data/saku.db`).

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

## CLI & Operational Tools

```bash
# Cek status LaunchAgent, HTTP API, SQLite, Tailscale & Ollama
npm run macmini:status

# Backup aman SQLite (atomic WAL-safe, rotasi 30 file)
npm run backup

# Catat & audit langsung dari terminal Mac mini
npm run saku -- summary
npm run saku -- audit
npm run saku -- add 45000 Food "Nasi padang" --account="QRIS / GoPay"
npm run saku -- add 78000 Coffee "Kopi susu sore" --impulsive --trigger="Laper / Bosen"

# Impor CSV dari Google Sheet tab Spending
npm run import:csv -- ~/Downloads/Spending.csv

# Jalankan automated tests
npm test
```

## Project Skills

Repo ini menyertakan 2 specialized skills di `.agents/skills/`:
- [`spending-monthly-audit`](.agents/skills/spending-monthly-audit/SKILL.md) — Audit mendalam database pengeluaran bulanan (`data/saku.db`), pola impulsif, bocor halus, dan rekomendasi realokasi pos.
- [`macmini-pwa-ops`](.agents/skills/macmini-pwa-ops/SKILL.md) — Operasi, diagnosis, update, backup SQLite, Tailscale Serve HTTPS, dan troubleshooting iPhone PWA di Mac mini.
