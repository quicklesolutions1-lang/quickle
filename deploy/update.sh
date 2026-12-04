#!/usr/bin/env bash
# Deploy the latest version of Quickle from GitHub (main branch).
# Run on the server:  sudo /opt/quickle/app/deploy/update.sh
set -euo pipefail
cd /opt/quickle/app
echo "==> Backing up the database first"
/opt/quickle/app/deploy/backup.sh
echo "==> Getting the latest code"
sudo -u quickle git fetch --quiet origin main
sudo -u quickle git reset --quiet --hard origin/main
echo "==> Installing packages"
sudo -u quickle -H bash -c 'cd /opt/quickle/app && pnpm install --frozen-lockfile --prod=false'
echo "==> Building the web app"
sudo -u quickle -H bash -c 'cd /opt/quickle/app && pnpm --filter @quickle/web build'
echo "==> Restarting (database updates run automatically on start)"
systemctl restart quickle
sleep 4
if curl -fsS http://127.0.0.1:3000/api/health >/dev/null; then
  echo "==> Quickle is running: version $(git rev-parse --short HEAD)"
else
  echo "!! Quickle didn't start. See: journalctl -u quickle -n 100"
  exit 1
fi
