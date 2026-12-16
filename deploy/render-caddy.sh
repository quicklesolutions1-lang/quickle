#!/usr/bin/env bash
# Write the web server settings (/etc/caddy/Caddyfile) from the template,
# using the web address in /etc/quickle/quickle.env, and reload if they changed.
#   app.yourdomain.com -> the Quickle app
#   yourdomain.com     -> your public website (only when the app address starts with "app.")
set -euo pipefail
APP=/opt/quickle/app
ENV_FILE=/etc/quickle/quickle.env
APP_URL=$(grep -E '^APP_URL=' "$ENV_FILE" | tail -1 | cut -d= -f2- | tr -d "\"' ")
DOMAIN=${APP_URL#https://}
DOMAIN=${DOMAIN%%/*}
SITE=${DOMAIN#app.}
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
if [[ $SITE == "$DOMAIN" ]]; then
  sed -e "s/{\$QUICKLE_DOMAIN}/$DOMAIN/g" -e '/^# SITE START/,/^# SITE END/d' "$APP/deploy/Caddyfile.template" > "$tmp"
else
  sed -e "s/{\$QUICKLE_DOMAIN}/$DOMAIN/g" -e "s/{\$QUICKLE_SITE_DOMAIN}/$SITE/g" "$APP/deploy/Caddyfile.template" > "$tmp"
fi
if cmp -s "$tmp" /etc/caddy/Caddyfile; then
  exit 0
fi
caddy validate --config "$tmp" --adapter caddyfile >/dev/null
install -m 644 "$tmp" /etc/caddy/Caddyfile
mkdir -p /var/log/caddy && chown caddy:caddy /var/log/caddy
systemctl reload caddy
echo "==> Web server settings updated"
