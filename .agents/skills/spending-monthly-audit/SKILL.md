---
name: spending-monthly-audit
description: Audit pengeluaran bulanan dari database SQLite Saku (data/saku.db) untuk mengevaluasi kepatuhan budget per pos, burn-rate harian, pemicu belanja impulsif, bocor halus (latte factor), analisa keterangan & kesesuaian kategori (dual-pos), serta menyusun rekomendasi batasan dan realokasi pos bulan berikutnya.
---
# Spending Monthly Audit (Saku Personal Finance)

Gunakan skill ini ketika pengguna meminta review/audit pengeluaran bulanan (mis. Desember 2026), evaluasi pos yang jebol, audit kesesuaian keterangan vs kategori, analisis kebiasaan impulsif, atau saran penyesuaian budget bulan depan dari aplikasi **Saku**.

## Sumber Data & Harness

- Database SQLite utama: `data/saku.db` (di Mac mini pengguna; jika audit dijalankan di cloud/remote, minta pengguna menjalankan `npm run saku -- audit YYYY-MM --markdown` di Mac mini lalu paste outputnya, atau ekspor CSV dari tab Catat).
- Engine analitik, categorizer & CLI bawaan:
  - `npm run saku -- summary [YYYY-MM]`
  - `npm run saku -- audit [YYYY-MM] --markdown`
  - `npm run saku -- categorize "<keterangan>"`
  - `npm run eval` (Evaluation harness categorizer & OCR struk Indonesia)
  - `server/analytics.mjs` (`getMonthlyReport`), `server/categorizer.mjs` (`auditDescriptionCategories`), `server/ai-coach.mjs` (`buildLocalCoachSummary`)

## Workflow Audit

1. **Verifikasi ketersediaan data**:
   - Jika database lokal tersedia di workspace, jalankan:
     ```bash
     npm run saku -- summary YYYY-MM
     npm run saku -- audit YYYY-MM --markdown
     ```
   - Jika database ada di Mac mini pengguna (tidak ada di VM ini), minta pengguna paste hasil `npm run saku -- audit YYYY-MM --markdown` atau file CSV ekspor bulan tersebut — jangan pernah mengarang angka transaksi.
2. **Inspeksi mendalam**:
   - Cek pos merah (`>= 100%`) dan pos kuning (`70–99%`) beserta sisa jatah harian (`dailySafe`), termasuk transaksi **Dual-Kategori** (Split Budget & Tag ke-2).
   - Cek **Analisa Keterangan** (`descriptionInsights.topKeywords` & `mismatchSuggestions`): identifikasi merchant/kata kunci paling boros dan transaksi yang masuk pos kurang tepat.
   - Bandingkan tren 3 bulan terakhir (MoM delta pada total spending, Wants %, dan Impulsif %).
   - Identifikasi **pemicu impulsif dominan** (`impulse_trigger`), **jam rawan** (Late Night `22:00–05:00`), **lonjakan akhir pekan**, dan **bocor halus** (transaksi kecil ≤ Rp 125.000 yang sering berulang).
3. **Susun Laporan Audit 1 Halaman (Bahasa Indonesia, konkret dengan angka Rp)**:
   - **Skor Disiplin & Status Pace**: Total spending vs budget, burn-rate aktual vs ideal harian, proyeksi akhir bulan.
   - **Peta Pos Kritis & Kesesuaian Kategori**: Pos merah/kuning + daftar transaksi salah kategori yang perlu dipindah atau dijadikan Dual-Pos.
   - **Bedah Kebiasaan Impulsif & Kata Kunci Keterangan**: Total Rp impulsif, top trigger, merchant/kata kunci paling sering bocor, dan bocor halus terbesar.
   - **Batasan Konkret Minggu/Bulan Depan**: Hard daily cap (`Rp X / hari`), cooling-off threshold (`24 jam untuk Wants > Rp X`), dan aturan friksi metode bayar.
   - **Usulan Realokasi Pos**: Geser budget dari pos longgar ke pos Needs yang konsisten ketat tanpa menaikkan total spending cap.

## Prinsip Coaching

- Selalu gunakan angka Rupiah spesifik dari data asli, bukan saran generik.
- Fokus murni pada **spending control & habit design** — tegas tapi empatik, tidak menghakimi.
