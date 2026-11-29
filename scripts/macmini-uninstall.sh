#!/usr/bin/env bash
set -euo pipefail

LABEL="com.bojjifomo.saku"
PLIST_PATH="$HOME/Library/LaunchAgents/${LABEL}.plist"

if [ "$(uname -s)" = "Darwin" ]; then
  launchctl bootout "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true
  rm -f "$PLIST_PATH"
  echo "✅ LaunchAgent dihapus: $PLIST_PATH"
fi

TS_HTTPS_PORT="${TAILSCALE_HTTPS_PORT:-8444}"
if command -v tailscale >/dev/null 2>&1; then
  tailscale serve --https="${TS_HTTPS_PORT}" off >/dev/null 2>&1 || true
  if [ -n "${TAILSCALE_SERVICE:-}" ]; then
    tailscale serve --service="${TAILSCALE_SERVICE}" off >/dev/null 2>&1 || true
  fi
  echo "✅ Tailscale serve untuk Saku (port :${TS_HTTPS_PORT}) dimatikan tanpa mengganggu app lain."
fi

echo "ℹ️  Database lokal data/saku.db TIDAK dihapus."
