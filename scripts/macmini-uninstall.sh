#!/usr/bin/env bash
set -euo pipefail

LABEL="com.bojjifomo.saku"
PLIST_PATH="$HOME/Library/LaunchAgents/${LABEL}.plist"

if [ "$(uname -s)" = "Darwin" ]; then
  launchctl bootout "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true
  rm -f "$PLIST_PATH"
  echo "✅ LaunchAgent dihapus: $PLIST_PATH"
fi

if command -v tailscale >/dev/null 2>&1; then
  tailscale serve reset >/dev/null 2>&1 || true
  echo "✅ Tailscale serve di-reset."
fi

echo "ℹ️  Database lokal data/saku.db TIDAK dihapus."
