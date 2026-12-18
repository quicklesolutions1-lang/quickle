#!/usr/bin/env bash
# Deploy the latest version of Quickle from GitHub (main branch).
# Run on the server:  sudo /opt/quickle/app/deploy/update.sh
set -euo pipefail
APP=/opt/quickle/app
cd $APP
# The code belongs to the quickle user; let root read it too (avoids git's
# "detected dubious ownership" warning when this runs with sudo).
git config --global --get-all safe.directory 2>/dev/null | grep -qx "$APP" || git config --global --add safe.directory "$APP"
if [[ -z ${QUICKLE_UPDATE_FRESH:-} ]]; then
  echo "==> Backing up the database first"
  $APP/deploy/backup.sh
  echo "==> Getting the latest code"
  sudo -u quickle git fetch --quiet origin main
  sudo -u quickle git reset --quiet --hard origin/main
  # Finish with the newest copy of this script (the one just downloaded).
  QUICKLE_UPDATE_FRESH=1 exec bash $APP/deploy/update.sh
fi
echo "==> Installing packages"
sudo -u quickle -H bash -c 'cd /opt/quickle/app && pnpm install --frozen-lockfile --prod=false'
echo "==> Building the web app"
sudo -u quickle -H bash -c 'cd /opt/quickle/app && pnpm --filter @quickle/web build'
echo "==> Checking the web server settings"
bash $APP/deploy/render-caddy.sh
echo "==> Restarting (database updates run automatically on start)"
systemctl restart quickle
# Starting takes a little while on the small server, so wait up to a minute.
ok=""
for _ in $(seq 1 30); do
  sleep 2
  if curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1; then ok=1; break; fi
done
if [[ -n $ok ]]; then
  echo "==> Quickle is running: version $(sudo -u quickle git -C $APP rev-parse --short HEAD)"
else
  echo "!! Quickle didn't start. See: journalctl -u quickle -n 100"
  exit 1
fi
