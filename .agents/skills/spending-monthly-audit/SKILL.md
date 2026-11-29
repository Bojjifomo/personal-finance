---
name: spending-monthly-audit
description: Audit pengeluaran bulanan dari database SQLite Saku (data/saku.db) untuk mengevaluasi kepatuhan budget per pos, burn-rate harian, pemicu belanja impulsif, bocor halus (latte factor), dan menyusun rekomendasi batasan serta realokasi pos bulan berikutnya.
---
# Spending Monthly Audit (Saku Personal Finance)

Gunakan skill ini ketika pengguna meminta review/audit pengeluaran bulanan, evaluasi pos yang jebol, analisis kebiasaan impulsif, atau saran penyesuaian budget bulan depan dari aplikasi **Saku**.

## Sumber Data

- Database SQLite utama: `data/saku.db` (atau path di env `SAKU_DB_PATH`).
- Engine analitik & CLI bawaan:
  - `npm run saku -- summary [YYYY-MM]`
  - `npm run saku -- audit [YYYY-MM]`
  - `server/analytics.mjs` (`getMonthlyReport`)
  - `server/ai-coach.mjs` (`buildLocalCoachSummary`)

## Workflow Audit

1. **Verifikasi ketersediaan data**:
   Jalankan CLI ringkasan & audit untuk bulan target (default bulan berjalan):
   ```bash
   npm run saku -- summary YYYY-MM
   npm run saku -- audit YYYY-MM
   ```
2. **Inspeksi mendalam ke SQLite** (hanya query `SELECT`, jangan ubah data tanpa izin user):
   - Cek top 5 transaksi terbesar bulan ini (`transactions JOIN categories`).
   - Bandingkan tren 3 bulan terakhir (MoM delta pada total spending, Wants %, dan Impulsif %).
   - Identifikasi **pemicu impulsif dominan** (`impulse_trigger`), **jam rawan** (terutama Late Night `22:00–05:00`), **lonjakan akhir pekan**, dan **bocor halus** (transaksi kecil ≤ Rp 125.000 yang sering berulang).
   - Cek pos merah (`>= 100%`) dan pos kuning (`70–99%`) beserta sisa jatah harian (`dailySafe`).
3. **Susun Laporan Audit 1 Halaman (Bahasa Indonesia, konkret dengan angka Rp)**:
   - **Skor Disiplin & Status Pace**: Total spending vs budget, burn-rate aktual vs ideal harian, proyeksi akhir bulan.
   - **Peta Pos Kritis**: Daftar pos merah/kuning dan pos mana yang masih surplus.
   - **Bedah Kebiasaan Impulsif**: Total Rp impulsif, top trigger, jam/hari paling rawan, dan bocor halus terbesar.
   - **Batasan Konkret Minggu/Bulan Depan**:
     - Hard daily cap (`Rp X / hari`)
     - Cooling-off threshold (`24 jam untuk Wants > Rp X`)
     - Aturan friksi metode bayar (mis. pisahkan budget mingguan QRIS/e-wallet)
   - **Usulan Realokasi Pos**: Hanya usulkan penggeseran budget dari pos longgar ke pos Needs yang konsisten ketat, tanpa menaikkan total spending cap.

## Prinsip Coaching

- Selalu gunakan angka Rupiah spesifik dari database, bukan saran generik.
- Fokus murni pada **spending control & habit design** (friksi, batas harian, pemicu lingkungan) — tegas tapi empatik, tidak menghakimi.
