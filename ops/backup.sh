#!/bin/sh
# Consistent copy of the live SQLite database. Usage: ops/backup.sh [db-file] [backup-dir]
# Backups contain candidate data: keep them no longer than your retention period
# (default below: 14 days), because deleting a candidate does not reach into old copies.
set -eu
DB="${1:-data/interviewer.db}"
OUT="${2:-backups}"
KEEP_DAYS="${KEEP_DAYS:-14}"
mkdir -p "$OUT"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
sqlite3 "$DB" ".backup '$OUT/interviewer-$STAMP.db'"
find "$OUT" -name 'interviewer-*.db' -mtime +"$KEEP_DAYS" -delete
echo "$OUT/interviewer-$STAMP.db"
