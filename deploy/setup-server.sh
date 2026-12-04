#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 server for Quickle.
#
# Run as root on the new DigitalOcean droplet (paste into the droplet's
# Console):   bash setup-server.sh
#
# It installs PostgreSQL, Node.js, pnpm and Caddy (automatic HTTPS), adds a
# firewall, swap memory and nightly backups, downloads Quickle from GitHub,
# and starts it. It asks a few questions first. Safe to run again.
set -euo pipefail

REPO="git@github.com:quicklesolutions1-lang/quickle.git"
APP=/opt/quickle/app
ENV_FILE=/etc/quickle/quickle.env

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

if [[ $EUID -ne 0 ]]; then echo "Please run as root."; exit 1; fi

say "A few questions"
read -rp "Your Quickle web address (for example app.yourdomain.com): " DOMAIN
DOMAIN=${DOMAIN#https://}; DOMAIN=${DOMAIN%%/*}
read -rp "Telnyx API key (press Enter to add it later): " TELNYX_API_KEY
read -rp "Telnyx public key for webhooks (press Enter to add it later): " TELNYX_PUBLIC_KEY

say "Updating Ubuntu and turning on automatic security updates"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get upgrade -yq
apt-get install -yq curl git ufw unattended-upgrades ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https
dpkg-reconfigure -f noninteractive unattended-upgrades
timedatectl set-timezone UTC

say "Adding 1 GB of swap memory (helps the small server)"
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

say "Firewall: only SSH and web traffic"
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

say "Installing PostgreSQL 16"
apt-get install -yq postgresql
systemctl enable --now postgresql

say "Installing Node.js 22 and pnpm"
if ! command -v node >/dev/null || [[ $(node -v) != v22* ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -yq nodejs
fi
npm install -g --silent pnpm@10.28.0

say "Installing Caddy (web server with automatic HTTPS)"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q && apt-get install -yq caddy
fi

say "Creating the quickle user and database"
id quickle >/dev/null 2>&1 || useradd --system --create-home --home-dir /opt/quickle --shell /bin/bash quickle
chmod 755 /opt/quickle   # the web server reads the built app from here
mkdir -p /etc/quickle /var/backups/quickle
chmod 700 /var/backups/quickle
DB_PASSWORD_FILE=/etc/quickle/.db-password
[[ -f $DB_PASSWORD_FILE ]] || (umask 077 && openssl rand -base64 32 | tr -d '/+=' > $DB_PASSWORD_FILE)
DB_PASSWORD=$(cat $DB_PASSWORD_FILE)
sudo -u postgres psql -v ON_ERROR_STOP=1 -q <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'quickle') THEN
    CREATE ROLE quickle LOGIN PASSWORD '$DB_PASSWORD';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'quickle_app') THEN
    CREATE ROLE quickle_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END
\$\$;
GRANT quickle_app TO quickle WITH ADMIN OPTION;
SQL
sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='quickle'" | grep -q 1 || sudo -u postgres createdb -O quickle quickle

say "Settings file ($ENV_FILE)"
if [[ ! -f $ENV_FILE ]]; then
  umask 077
  cat > $ENV_FILE <<CONF
NODE_ENV=production
APP_URL=https://$DOMAIN
DATABASE_URL=postgres://quickle:$DB_PASSWORD@127.0.0.1:5432/quickle
AUTH_SECRET=$(openssl rand -base64 48 | tr -d '/+=')
HOST=127.0.0.1
PORT=3000
LOG_LEVEL=info
SMS_PROVIDER=telnyx
TELNYX_API_KEY=$TELNYX_API_KEY
TELNYX_PUBLIC_KEY=$TELNYX_PUBLIC_KEY
CONF
  chown root:quickle $ENV_FILE
  chmod 640 $ENV_FILE
fi

say "GitHub access (read-only key for this server)"
KEY=/opt/quickle/.ssh/id_ed25519
if [[ ! -f $KEY ]]; then
  sudo -u quickle mkdir -p /opt/quickle/.ssh
  sudo -u quickle ssh-keygen -q -t ed25519 -N "" -C "quickle-server-$DOMAIN" -f $KEY
  sudo -u quickle bash -c 'ssh-keyscan -t ed25519 github.com >> /opt/quickle/.ssh/known_hosts 2>/dev/null'
fi
if [[ ! -d $APP/.git ]]; then
  echo
  echo "Add this key to GitHub (repository Settings > Deploy keys > Add deploy key, read-only):"
  echo
  cat $KEY.pub
  echo
  read -rp "Press Enter once the key is added... "
  until sudo -u quickle git clone --quiet "$REPO" "$APP"; do
    read -rp "GitHub didn't accept the key yet. Press Enter to try again... "
  done
fi

say "Installing Quickle"
cp $APP/deploy/quickle.service /etc/systemd/system/quickle.service
systemctl daemon-reload
systemctl enable quickle
sed "s/{\$QUICKLE_DOMAIN}/$DOMAIN/" $APP/deploy/Caddyfile.template > /etc/caddy/Caddyfile
mkdir -p /var/log/caddy && chown caddy:caddy /var/log/caddy
cat > /etc/cron.d/quickle-backup <<CRON
# Nightly database backup at 3:15 AM (server time, UTC)
15 3 * * * root $APP/deploy/backup.sh
CRON
chmod +x $APP/deploy/*.sh
$APP/deploy/update.sh
systemctl reload caddy || systemctl restart caddy

say "Done"
echo "Open https://$DOMAIN in your browser to create your Quickle account."
echo "(If the page doesn't load yet, the domain's DNS may still be updating. Give it a few minutes.)"
echo
echo "Telnyx: set your messaging profile's webhook URL to https://$DOMAIN/api/webhooks/telnyx"
echo "To change settings later:  nano $ENV_FILE  then  systemctl restart quickle"
