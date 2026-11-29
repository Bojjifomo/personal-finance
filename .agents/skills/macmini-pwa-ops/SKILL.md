---
name: macmini-pwa-ops
description: Deploy, diagnose, back up, update, and troubleshoot the Saku Spending Tracker PWA hosted on Mac mini and accessed via iPhone Add to Home Screen (launchd LaunchAgent, Tailscale Serve HTTPS, SQLite WAL backup, Ollama local AI, and Apple Shortcuts quick-add).
---
# Mac mini PWA Operations (Saku)

Gunakan skill ini saat pengguna ingin memasang, memperbarui, memeriksa kesehatan, mem-backup, atau memperbaiki kendala akses iPhone PWA untuk aplikasi **Saku** yang berjalan di Mac mini.

## Arsitektur Operasi

- **App Runtime**: Single Node.js 22.5+ process (`server/index.mjs`) menyajikan REST API + static PWA (`dist/`) di `127.0.0.1:3456`.
- **Database**: SQLite WAL lokal di `data/saku.db` (via built-in `node:sqlite`).
- **Daemon macOS**: `launchd` LaunchAgent di `~/Library/LaunchAgents/com.bojjifomo.saku.plist` (`RunAtLoad=true`, `KeepAlive=true`).
- **HTTPS Remote Access untuk iPhone**: `tailscale serve --bg http://127.0.0.1:3456` → `https://<mac-mini>.<tailnet>.ts.net`.

## Command Standar

1. **Install / Re-apply LaunchAgent & Tailscale Serve**:
   ```bash
   npm run macmini:setup
   ```
2. **Health Doctor (cek LaunchAgent, HTTP `/api/health`, SQLite, Tailscale Serve, Ollama, dan log error)**:
   ```bash
   npm run macmini:status
   ```
3. **Update kode & rebuild tanpa kehilangan data**:
   ```bash
   git pull
   npm install
   npm run build
   npm test
   launchctl kickstart -k "gui/$(id -u)/com.bojjifomo.saku"
   ```
4. **Backup SQLite aman (atomic `VACUUM INTO` + rotasi 30 file)**:
   ```bash
   npm run backup
   # Atau arahkan langsung ke iCloud Drive:
   SAKU_BACKUP_DIR="$HOME/Library/Mobile Documents/com~apple~CloudDocs/Backups/Saku" npm run backup
   ```

## Checklist Troubleshooting iPhone PWA

- **Tidak bisa diakses dari 4G/5G**:
  1. Cek Mac mini sleep settings (`System Settings → Energy → Prevent automatic sleeping when display is off`).
  2. Cek `tailscale status` & `tailscale serve status` di Mac mini.
  3. Pastikan Tailscale iPhone login di akun sama dan **VPN On Demand** aktif.
- **Add to Home Screen tidak standalone / Service Worker gagal**:
  1. Wajib akses lewat URL HTTPS Tailscale (`https://<mac>.ts.net`), bukan `http://192.168.x.x`.
  2. Wajib tambah ke Home Screen lewat **Safari** di iPhone.
  3. Pastikan MagicDNS & HTTPS Certificates aktif di Tailscale Admin Console.
- **Ollama lokal tidak merespons di AI Coach**:
  1. Verifikasi `curl http://127.0.0.1:11434/api/tags`.
  2. Pastikan model yang dipilih di Settings sudah di-pull (`ollama pull qwen2.5:7b`).
- **Apple Shortcuts Quick-Add gagal (401)**:
  1. Verifikasi header `x-quick-add-token` sama dengan token di halaman **Atur Pos & Setup**.
