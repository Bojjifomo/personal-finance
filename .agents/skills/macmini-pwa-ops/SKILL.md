---
name: macmini-pwa-ops
description: Deploy, diagnose, back up, update, and troubleshoot the Saku Spending Tracker PWA hosted on Mac mini and accessed via iPhone Add to Home Screen (launchd LaunchAgent, Tailscale Serve/Services HTTPS, Apple Vision OCR receipt scanning, SQLite WAL backup, Ollama local AI, and Apple Shortcuts quick-add).
---
# Mac mini PWA Operations (Saku)

Gunakan skill ini saat pengguna ingin memasang, memperbarui, memeriksa kesehatan, mem-backup, atau memperbaiki kendala akses iPhone PWA & scan struk untuk aplikasi **Saku** yang berjalan di Mac mini.

## Arsitektur Operasi

- **App Runtime**: Single Node.js 22.5+ process (`server/index.mjs`) menyajikan REST API + static PWA (`dist/`) di `127.0.0.1:3456`.
- **Database**: SQLite WAL lokal di `data/saku.db` (via built-in `node:sqlite`) dengan auto-migration idempoten saat startup (`PRAGMA table_info`).
- **Receipt OCR di Mac mini**:
  - Otomatis memakai **Apple Vision Neural Engine** (`scripts/macos-ocr.swift`) tanpa API key jika `AI_PROVIDER=local`.
  - Memakai Multimodal Vision LLM (**Gemini 2.5 Flash**, **OpenAI**, atau **Ollama Vision** seperti `qwen2.5vl:7b`) jika diaktifkan di Settings, dengan fallback otomatis ke Apple Vision OCR.
- **Daemon macOS**: `launchd` LaunchAgent di `~/Library/LaunchAgents/com.bojjifomo.saku.plist` (`RunAtLoad=true`, `KeepAlive=true`).
- **HTTPS Remote Access untuk iPhone** (terpisah dari app lain di Mac mini):
  - **Tailscale Service (Rekomendasi)**: `tailscale serve --service=svc:saku --https=443 http://127.0.0.1:3456` → `https://saku.<tailnet>.ts.net/` (memerlukan node bertag mis. `tag:server` + `autoApprovers` di Tailscale ACL).
  - **Dedicated Port**: `tailscale serve --bg --https=8444 http://127.0.0.1:3456` (tidak mengganggu port 443).

## Command Standar

1. **Update kode & rebuild di Mac mini tanpa kehilangan data**:
   ```bash
   git pull
   npm install
   npm run build
   npm test
   npm run eval
   launchctl kickstart -k "gui/$(id -u)/com.bojjifomo.saku"
   ```
2. **Health Doctor**:
   ```bash
   npm run macmini:status
   ```
3. **Backup SQLite aman (atomic `VACUUM INTO` + rotasi 30 file)**:
   ```bash
   npm run backup
   # Ke iCloud Drive:
   SAKU_BACKUP_DIR="$HOME/Library/Mobile Documents/com~apple~CloudDocs/Backups/Saku" npm run backup
   ```
4. **Test Scan Struk dari Terminal Mac mini**:
   ```bash
   npm run saku -- scan /path/to/struk.jpg
   ```

## Checklist Troubleshooting

- **Tailscale Services `service hosts must be tagged nodes`**: Tambahkan `tag:server` di Tailscale ACL (`tagOwners` + `autoApprovers.services` + `nodeAttrs` funnel jika ada app lain pakai Funnel), tag Mac mini di halaman Machines, lalu `tailscale serve clear svc:saku && tailscale serve --service=svc:saku --https=443 http://127.0.0.1:3456`.
- **Tidak bisa diakses dari 4G/5G**: Cek Mac mini sleep settings (`Prevent automatic sleeping when display is off`), `tailscale serve status`, dan **VPN On Demand** di app Tailscale iPhone.
- **Scan struk lokal lambat pertama kali**: Pertama kali menjalankan `swift scripts/macos-ocr.swift`, macOS mungkin membutuhkan beberapa detik inisialisasi; pemindaian berikutnya ~0.5–1.5 detik. Untuk akurasi itemisasi maksimal, aktifkan **Gemini API** atau **Ollama Vision (`ollama pull qwen2.5vl:7b`)**.
