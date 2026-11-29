#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DB_FILE="${SAKU_DB_PATH:-$APP_DIR/data/saku.db}"
BACKUP_DIR="${SAKU_BACKUP_DIR:-$APP_DIR/backups}"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT_FILE="$BACKUP_DIR/saku-${STAMP}.db"

if [ ! -f "$DB_FILE" ]; then
  echo "❌ Database tidak ditemukan di $DB_FILE"
  exit 1
fi

mkdir -p "$BACKUP_DIR"

# Safe online SQLite backup via Node 22 built-in VACUUM INTO (WAL-safe, atomic snapshot)
node --no-warnings=ExperimentalWarning -e "
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.argv[1]);
db.exec('PRAGMA wal_checkpoint(PASSIVE);');
db.exec(\"VACUUM INTO '\" + process.argv[2].replace(/'/g, \"''\") + \"'\");
db.close();
" "$DB_FILE" "$OUT_FILE"

# Keep last 30 backups
ls -1t "$BACKUP_DIR"/saku-*.db 2>/dev/null | tail -n +31 | xargs -r rm -f || true

echo "✅ Backup SQLite berhasil: $OUT_FILE ($(du -h "$OUT_FILE" | cut -f1))"
