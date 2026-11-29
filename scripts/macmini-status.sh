#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-3456}"
LABEL="com.bojjifomo.saku"

echo "=== Saku Mac mini Health Doctor ==="
echo ""

# 1. LaunchAgent status (macOS)
if [ "$(uname -s)" = "Darwin" ]; then
  if launchctl print "gui/$(id -u)/${LABEL}" >/dev/null 2>&1; then
    echo "✅ LaunchAgent ($LABEL): LOADED"
  else
    echo "❌ LaunchAgent ($LABEL): NOT LOADED (jalankan: npm run macmini:setup)"
  fi
fi

# 2. HTTP Health
if HEALTH="$(curl -fsS "http://127.0.0.1:${PORT}/api/health" 2>/dev/null)"; then
  echo "✅ HTTP API (127.0.0.1:${PORT}): OK"
  echo "   $HEALTH"
else
  echo "❌ HTTP API (127.0.0.1:${PORT}): UNREACHABLE"
fi

# 3. SQLite DB file
DB_FILE="${SAKU_DB_PATH:-$APP_DIR/data/saku.db}"
if [ -f "$DB_FILE" ]; then
  SIZE="$(du -h "$DB_FILE" | cut -f1)"
  echo "✅ SQLite DB: $DB_FILE ($SIZE)"
else
  echo "⚠️  SQLite DB belum terbentuk di $DB_FILE"
fi

# 4. Tailscale Serve
if command -v tailscale >/dev/null 2>&1; then
  echo ""
  echo "--- Tailscale Serve ---"
  tailscale serve status 2>/dev/null || echo "⚠️  Tailscale serve belum aktif"
else
  echo "ℹ️  Tailscale CLI tidak ditemukan di PATH"
fi

# 5. Ollama Local AI check
if curl -fsS "http://127.0.0.1:11434/api/tags" >/dev/null 2>&1; then
  echo ""
  echo "✅ Ollama lokal terdeteksi di http://127.0.0.1:11434"
else
  echo ""
  echo "ℹ️  Ollama tidak berjalan (Saku tetap pakai Local Behavioral Engine / Gemini / OpenAI)"
fi

# 6. Recent logs
if [ -f "$APP_DIR/logs/saku.err.log" ]; then
  echo ""
  echo "--- 10 Baris Terakhir Error Log ---"
  tail -n 10 "$APP_DIR/logs/saku.err.log" || true
fi
