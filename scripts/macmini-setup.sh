#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-3456}"
HOST="${HOST:-127.0.0.1}"
LABEL="com.bojjifomo.saku"
PLIST_PATH="$HOME/Library/LaunchAgents/${LABEL}.plist"
LOG_DIR="$APP_DIR/logs"

echo "=================================================="
echo "  Saku Spending Tracker — Mac mini Setup Wizard"
echo "=================================================="
echo "Repo dir : $APP_DIR"
echo "Port     : $PORT"

# 1. Check Node.js >= 22.5
if ! command -v node >/dev/null 2>&1; then
  echo "❌ Node.js tidak ditemukan. Install dulu via Homebrew: brew install node"
  exit 1
fi

NODE_BIN="$(command -v node)"
NODE_VER="$(node -v | sed 's/^v//')"
NODE_MAJOR="$(echo "$NODE_VER" | cut -d. -f1)"
NODE_MINOR="$(echo "$NODE_VER" | cut -d. -f2)"

if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 5 ]; }; then
  echo "❌ Node.js v22.5+ dibutuhkan untuk built-in SQLite (sekarang v${NODE_VER})."
  echo "   Jalankan: brew upgrade node"
  exit 1
fi
echo "✅ Node.js v${NODE_VER} ($NODE_BIN)"

# 2. Ensure .env exists
if [ ! -f "$APP_DIR/.env" ]; then
  cp "$APP_DIR/.env.example" "$APP_DIR/.env"
  echo "✅ Dibuat .env dari .env.example"
else
  echo "✅ Menggunakan .env yang sudah ada"
fi

# 3. Install dependencies & build PWA
echo "📦 Installing dependencies & building PWA..."
cd "$APP_DIR"
npm install
npm run build
mkdir -p "$LOG_DIR" "$APP_DIR/data"

# 4. Install macOS LaunchAgent (auto-start on boot & auto-restart on crash)
if [ "$(uname -s)" = "Darwin" ]; then
  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>--no-warnings=ExperimentalWarning</string>
    <string>${APP_DIR}/server/index.mjs</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${APP_DIR}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>NODE_ENV</key>
    <string>production</string>
    <key>PORT</key>
    <string>${PORT}</string>
    <key>HOST</key>
    <string>${HOST}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${LOG_DIR}/saku.out.log</string>
  <key>StandardErrorPath</key>
  <string>${LOG_DIR}/saku.err.log</string>
</dict>
</plist>
EOF

  launchctl bootout "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH"
  launchctl kickstart -k "gui/$(id -u)/${LABEL}"
  echo "✅ LaunchAgent terpasang & berjalan: $PLIST_PATH"
else
  echo "ℹ️  Bukan macOS — skip LaunchAgent. Jalankan manual dengan: npm start"
fi

# 5. Wait for local health check
sleep 2
if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
  echo "✅ Server Saku aktif di http://127.0.0.1:${PORT}"
else
  echo "⚠️  Server belum merespons di port ${PORT}. Cek log di ${LOG_DIR}/saku.err.log"
fi

# 6. Configure Tailscale Serve HTTPS on a dedicated port or Tailscale Service (never clobber port 443!)
TS_HTTPS_PORT="${TAILSCALE_HTTPS_PORT:-8444}"
TS_SERVICE="${TAILSCALE_SERVICE:-}"

if command -v tailscale >/dev/null 2>&1; then
  echo ""
  if [ -n "$TS_SERVICE" ]; then
    echo "🔒 Mengaktifkan Tailscale Service (${TS_SERVICE}) untuk Saku..."
    if tailscale serve --bg --service="${TS_SERVICE}" --https=443 "http://127.0.0.1:${PORT}" >/dev/null 2>&1; then
      echo "✅ Tailscale Service ${TS_SERVICE} aktif! Cek status: tailscale serve status"
    else
      echo "⚠️  Gagal mengaktifkan Tailscale Service ${TS_SERVICE}. Pastikan service sudah dibuat di Tailscale Admin Console → Services."
    fi
  else
    echo "🔒 Mengaktifkan Tailscale Serve HTTPS di port khusus :${TS_HTTPS_PORT} (tidak mengganggu port 443)..."
    if tailscale serve --bg --https="${TS_HTTPS_PORT}" "http://127.0.0.1:${PORT}" >/dev/null 2>&1; then
      TS_DNS="$(tailscale status --json 2>/dev/null | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log((d.Self?.DNSName || '').replace(/\.$/, ''));" 2>/dev/null || true)"
      echo "✅ Tailscale Serve aktif di port :${TS_HTTPS_PORT}!"
      if [ -n "$TS_DNS" ]; then
        echo ""
        echo "📱 BUKA URL INI DI SAFARI iPHONE (pastikan Tailscale aktif di iPhone):"
        echo "   https://${TS_DNS}:${TS_HTTPS_PORT}"
        echo ""
        echo "   Atau untuk nama domain sendiri (https://saku.<tailnet>.ts.net), jalankan:"
        echo "   TAILSCALE_SERVICE=svc:saku npm run macmini:setup"
      fi
    else
      echo "⚠️  Tailscale terpasang tapi belum login / HTTPS belum diaktifkan."
      echo "   Jalankan manual: tailscale serve --bg --https=${TS_HTTPS_PORT} http://127.0.0.1:${PORT}"
    fi
  fi
else
  echo ""
  echo "💡 Rekomendasi akses iPhone (HTTPS otomatis, aman tanpa buka port router):"
  echo "   1. Install Tailscale di Mac mini (App Store / brew install --cask tailscale) & iPhone"
  echo "   2. Aktifkan MagicDNS & HTTPS di https://login.tailscale.com/admin/dns"
  echo "   3. Jalankan: tailscale serve --bg --https=${TS_HTTPS_PORT} http://127.0.0.1:${PORT}"
fi

echo ""
echo "💡 Tips Mac mini Always-On:"
echo "   • System Settings → Energy → aktifkan 'Prevent automatic sleeping when display is off'"
echo "   • Tailscale Mac mini → aktifkan 'Start at Login'"
echo "   • Tailscale iPhone → aktifkan 'VPN On Demand' agar bisa buka Saku dari 4G/5G di mana saja"
echo "   • Cek kesehatan kapan saja: npm run macmini:status"
