#!/usr/bin/env bash
# Update Saku on the Mac mini and check that the new version is really the one being served.
set -Eeuo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-3456}"
LABEL="com.bojjifomo.saku"
URL="http://127.0.0.1:${PORT}"
STEP="mulai"
trap 'echo "❌ Berhenti di langkah: ${STEP}. Salin semua teks di atas ke Claude."' ERR

# One block, so replacing this file during the update cannot change what is running.
main() {
  cd "$APP_DIR"
  STEP="cek perubahan lokal"
  if ! git diff --quiet HEAD -- . ':!package-lock.json'; then
    echo "❌ Ada perubahan lokal yang belum disimpan, jadi update dihentikan. Tidak ada yang diubah:"
    git diff --stat HEAD -- . ':!package-lock.json'
    exit 1
  fi
  # npm may rewrite this file by itself. Keep a copy in the stash instead of dropping it.
  git diff --quiet HEAD -- package-lock.json || git stash push -q -m "saku update: package-lock.json" -- package-lock.json

  STEP="backup data"
  bash scripts/backup-db.sh
  STEP="ambil versi terbaru"
  git switch -q main
  git pull -q --ff-only
  STEP="pasang dan build"
  npm install --no-package-lock --no-audit --no-fund --loglevel=error
  npm run --silent build

  STEP="restart server"
  if ! launchctl kickstart -k "gui/$(id -u)/${LABEL}"; then
    echo "❌ Layanan Saku belum terpasang di Mac ini. Jalankan: npm run macmini:setup"
    exit 1
  fi

  STEP="cek server"
  for _ in $(seq 1 20); do
    curl -fsS "$URL/api/health" >/dev/null 2>&1 && break
    sleep 0.5
  done
  curl -fsS "$URL/api/health" >/dev/null
  local built served
  built="$(grep -o 'index-[A-Za-z0-9_-]*\.js' dist/index.html | head -1)"
  served="$(curl -fsS "$URL/" | grep -o 'index-[A-Za-z0-9_-]*\.js' | head -1 || true)"
  if [ -z "$built" ] || [ "$built" != "$served" ]; then
    echo "❌ Server di port ${PORT} menampilkan app dari folder lain, bukan dari ${APP_DIR}."
    echo "   Folder yang dipakai layanan:"
    grep -A1 WorkingDirectory "$HOME/Library/LaunchAgents/${LABEL}.plist" 2>/dev/null | tail -1 || true
    exit 1
  fi
  echo "✅ Saku sudah versi $(git rev-parse --short=7 HEAD). Buka lagi app-nya di iPhone atau iPad."
}
main "$@"; exit
