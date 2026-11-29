# Panduan Lengkap: Jalankan Saku di Mac mini & Akses sebagai App di iPhone

Dokumen ini merangkum hasil riset arsitektur paling aman, stabil, dan cepat untuk menjalankan **Saku Spending Tracker** di **Mac mini** dan memasangnya sebagai aplikasi **Add to Home Screen (PWA)** di **iPhone** — bisa diakses dari Wi-Fi rumah maupun jaringan seluler 4G/5G di luar rumah.

---

## 1. Kenapa Arsitektur Mac mini + Tailscale Serve + iOS PWA?

iOS Safari punya 2 syarat penting agar web app benar-benar terasa seperti aplikasi native saat di-**Add to Home Screen**:
1. **Wajib HTTPS valid** agar Service Worker (offline shell + cold-start cepat) aktif penuh. Akses via IP lokal biasa (`http://192.168.1.x:3456`) tidak mengaktifkan Service Worker dan tidak bisa diakses di luar rumah.
2. **Privasi finansial**: Data pengeluaran pribadi sebaiknya **tidak diekspos ke internet publik** tanpa lapisan privat.

| Opsi Akses | Keamanan | HTTPS Otomatis (iOS PWA) | Akses di Luar Rumah (4G/5G) | Biaya |
|---|---|---|---|---|
| **Tailscale + `tailscale serve` (Rekomendasi #1)** | Sangat tinggi (WireGuard VPN privat antar device-mu saja) | Ya (`https://<mac>.ts.net`, Let's Encrypt otomatis) | Ya, mulus | Gratis (Personal) |
| Cloudflare Tunnel + Access | Tinggi (butuh domain + OTP login) | Ya | Ya | Domain berbayar |
| Wi-Fi Lokal (`http://mac-mini.local:3456`) | Hanya di LAN rumah | Tidak (HTTP) | Tidak | Gratis |

---

## 2. Setup di Mac mini (Sekali Jalan ~5 Menit)

### Langkah A — Prasyarat di Mac mini
1. Pastikan **Node.js v22.5+** terpasang (untuk built-in `node:sqlite`, tanpa compile C++):
   ```bash
   brew install node
   node -v   # pastikan >= v22.5.0
   ```
2. Install **Tailscale** di Mac mini (App Store atau `brew install --cask tailscale`), lalu login.
3. Aktifkan **MagicDNS** dan **HTTPS Certificates** di [Tailscale Admin Console → DNS](https://login.tailscale.com/admin/dns).
4. Di menu Tailscale Mac mini, centang **Start at Login**.

### Langkah B — Clone & Jalankan Setup Otomatis
```bash
git clone https://github.com/Bojjifomo/personal-finance.git
cd personal-finance
npm run macmini:setup
```

Script `macmini-setup.sh` akan otomatis:
- Memverifikasi Node.js v22.5+
- Membuat `.env`, install dependencies, dan build PWA production (`dist/`)
- Memasang macOS **LaunchAgent** (`~/Library/LaunchAgents/com.bojjifomo.saku.plist`) supaya Saku otomatis jalan setiap Mac mini nyala dan auto-restart jika crash
- Menjalankan `tailscale serve --bg http://127.0.0.1:3456` dan mencetak URL HTTPS privatmu (`https://<nama-mac-mini>.<tailnet>.ts.net`)

### Langkah C — Pastikan Mac mini Tidak Tidur (Always-On)
Buka **System Settings → Energy** di Mac mini:
- Aktifkan **Prevent automatic sleeping when the display is off**
- Aktifkan **Start up automatically after a power failure**
- Aktifkan **Wake for network access**

---

## 3. Pasang sebagai App di iPhone (Add to Home Screen)

1. Install **Tailscale** dari App Store di iPhone, login dengan akun yang sama dengan Mac mini.
2. Di aplikasi Tailscale iPhone → **Settings → VPN On Demand** → aktifkan agar iPhone selalu otomatis terhubung ke Mac mini baik di Wi-Fi maupun 4G/5G (trafik internet biasa tetap langsung, hanya akses ke Mac mini yang melewati tunnel privat).
3. Buka **Safari** di iPhone (wajib Safari, bukan Chrome, untuk standalone PWA iOS) dan buka URL:
   ```
   https://<nama-mac-mini>.<tailnet>.ts.net
   ```
4. Tap ikon **Share** (kotak panah ke atas di bawah layar) → pilih **Add to Home Screen** → tap **Add**.
5. Buka ikon **Saku** dari Home Screen! Aplikasi akan berjalan fullscreen tanpa address bar Safari, lengkap dengan dukungan safe-area Dynamic Island & Home Indicator.

---

## 4. Bonus Power-User: Apple Shortcuts (Catat Spending 2 Detik via Back Tap / Action Button)

Saku punya endpoint khusus `POST /api/quick-add` yang bisa dipanggil langsung dari **Apple Shortcuts** di iPhone:

1. Buka Saku → **Atur Pos & Setup** → salin **URL Quick-Add** dan **`x-quick-add-token`**.
2. Di iPhone, buka app **Shortcuts** → buat Shortcut baru bernama `Catat Saku`:
   - Action 1: **Ask for Input** (Number) → prompt: `Berapa Rupiah?`
   - Action 2: **Choose from Menu / List** → daftar pos favorit (`Food`, `Coffee & Nongkrong`, `Transportation`, `Shopping`, `Supplies`)
   - Action 3: **Ask for Input** (Text) → prompt: `Untuk apa?`
   - Action 4: **Get Contents of URL**:
     - URL: `https://<nama-mac-mini>.<tailnet>.ts.net/api/quick-add`
     - Method: `POST`
     - Headers: `x-quick-add-token`: `<token dari Settings>`, `Content-Type`: `application/json`
     - Request Body (JSON):
       - `amount`: hasil Action 1
       - `category`: hasil Action 2
       - `description`: hasil Action 3
   - Action 5: **Show Notification** → tampilkan field `message` dari respons JSON (langsung muncul sisa budget pos & aman/hari!).
3. Pasang Shortcut ini ke **Settings → Accessibility → Touch → Back Tap (Double Tap)** atau **Action Button** / **Lock Screen Widget**.

---

## 5. Setup AI Coach (100% Lokal di Mac mini via Ollama atau Gemini API)

Saku memiliki **2 lapis AI Coach**:
1. **Local Behavioral Engine (Default)**: Selalu aktif instan & offline — menghitung Skor Disiplin (0–100), batas aman/hari, rasio impulsif, pemicu emosi, bocor halus (latte factor), dan simulator *"Boleh Beli Nggak?"*.
2. **Deep LLM Summary (Opsional)**:
   - **Opsi A — Ollama di Mac mini (100% Privat & Gratis)**:
     ```bash
     brew install ollama
     brew services start ollama
     ollama pull qwen2.5:7b
     ```
     Lalu di Saku → **Atur Pos & Setup** → pilih AI Provider `Ollama Local di Mac mini`, model `qwen2.5:7b`.
   - **Opsi B — Google Gemini API**:
     Masukkan API key Gemini di **Atur Pos & Setup** → pilih `Google Gemini API` (`gemini-2.5-flash`).

---

## 6. Backup Otomatis Database SQLite ke iCloud Drive

Semua data tersimpan di 1 file SQLite (`data/saku.db`). Untuk backup aman ke iCloud Drive Mac mini:

```bash
SAKU_BACKUP_DIR="$HOME/Library/Mobile Documents/com~apple~CloudDocs/Backups/Saku" npm run backup
```

Kamu bisa menjadwalkannya tiap malam pukul 23:30 via `crontab -e`:
```cron
30 23 * * * SAKU_BACKUP_DIR="$HOME/Library/Mobile Documents/com~apple~CloudDocs/Backups/Saku" /bin/bash /path/to/personal-finance/scripts/backup-db.sh
```

---

## 7. Troubleshooting Cepat

- **Cek kesehatan sistem di Mac mini**: `npm run macmini:status`
- **Restart server setelah `git pull`**:
  ```bash
  git pull && npm run build && launchctl kickstart -k "gui/$(id -u)/com.bojjifomo.saku"
  ```
- **iPhone tidak bisa konek saat di luar rumah**: Pastikan Tailscale VPN aktif di iPhone dan Mac mini tidak dalam mode sleep.
- **Icon / tampilan PWA belum update di iPhone**: Hapus shortcut Saku di Home Screen, tutup Safari, buka ulang URL di Safari, lalu Add to Home Screen kembali.
