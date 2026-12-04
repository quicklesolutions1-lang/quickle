#!/usr/bin/env bash
# Nightly database backup, kept for 14 days. Runs from /etc/cron.d/quickle-backup.
set -euo pipefail
DIR=/var/backups/quickle
mkdir -p "$DIR"
STAMP=$(date +%Y-%m-%d_%H%M)
sudo -u postgres pg_dump --format=custom --dbname=quickle --file="$DIR/quickle_$STAMP.dump"
chmod 600 "$DIR/quickle_$STAMP.dump"
find "$DIR" -name 'quickle_*.dump' -mtime +14 -delete
