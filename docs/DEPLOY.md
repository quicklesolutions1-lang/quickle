# Putting Quickle online

This is a one-time setup, about 30–45 minutes. You need:

| What | Cost | Where |
|---|---|---|
| DigitalOcean server ("Droplet"), Basic, Regular, 1 GB / 1 CPU | $6/month | digitalocean.com |
| Weekly server backups (optional, not needed) | $1.20/month | tick "Backups" when creating the droplet |
| A domain name | about $10–15/year | Porkbun (about $11.81/year, same price to renew) |
| Telnyx phone number with SMS | about $1/month + per text | your Telnyx account |

Quickle itself also makes its own nightly database backup on the server,
kept for 14 days, at no extra cost.

## 1. Create the server

1. In DigitalOcean: **Create → Droplets**.
2. Region: the one closest to you (for example New York).
3. Image: **Ubuntu 24.04 (LTS) x64**.
4. Size: **Basic → Regular → $6/mo (1 GB, 1 CPU)**.
5. Authentication: choose **Password** and pick a long one (save it in your
   password manager). An SSH key is fine too if you have one.
6. Leave **Backups** unticked: Quickle makes its own nightly backup.
7. Hostname: `quickle`. Create it, and copy its **IPv4 address**.

## 2. Point your domain at the server

At your domain registrar, add a DNS record:

| Type | Name | Value |
|---|---|---|
| A | `app` (or `@` for the bare domain) | the droplet's IPv4 address |

Quickle will then live at `https://app.yourdomain.com`. DNS changes usually
take a few minutes, sometimes up to an hour.

### Your public website (for 10DLC)

When the app lives at `app.yourdomain.com`, the same server also serves a
small public website at `yourdomain.com`: a home page, a contact form with an
optional text-message opt-in box, a privacy policy and SMS terms. The wording
comes from **Account → Business** in Quickle. Form entries arrive as contacts
(source "Website form"); ticking the box records consent with proof and sends a
confirmation text.

To turn it on, add two more DNS records (and delete any "parking" records your
registrar added for `@`, `www` or `*`):

| Type | Name | Value |
|---|---|---|
| A | `@` (blank) | the droplet's IPv4 address |
| A | `www` | the droplet's IPv4 address |

`www.yourdomain.com` forwards to `yourdomain.com`. The HTTPS certificate is
fetched automatically once the records work.

## 3. Run the setup script

1. In DigitalOcean, open the droplet and click **Console** (a terminal in your
   browser). You're signed in as `root`.
2. Copy the script `deploy/setup-server.sh` into the server and run it.
   The simplest way: type `nano setup-server.sh`, paste the script, press
   `Ctrl+O`, `Enter`, `Ctrl+X`, then run `bash setup-server.sh`.
3. It asks for your web address and your two Telnyx keys (you can leave the
   keys empty and add them later).
4. Midway it prints a **deploy key** (a line starting `ssh-ed25519`). It lets
   the server download Quickle's code from GitHub, read-only. Add it in
   GitHub: repository **Settings → Deploy keys → Add deploy key** (leave
   "Allow write access" off). Then press Enter.
5. When it says **Done**, open your web address. You'll see Quickle's
   first-run setup: create your account and save your recovery codes.

## 4. Connect Telnyx

In the Telnyx Mission Control portal:

1. **Keys & Credentials → API Keys**: create a key. **Keys & Credentials →
   Public Key**: copy it. If you skipped them in step 3, add both on the
   server: `nano /etc/quickle/quickle.env`, fill in `TELNYX_API_KEY=` and
   `TELNYX_PUBLIC_KEY=`, save, then `systemctl restart quickle`.
2. **Messaging → Messaging Profiles**: open your profile (or create one) and
   set **Send a webhook to this URL** to
   `https://app.yourdomain.com/api/webhooks/telnyx`
   (Quickle's **Numbers** page shows the exact address).
3. Make sure your number is assigned to that messaging profile.
4. In Quickle, **Numbers → Get from Telnyx** (or **Add number**).
5. Send yourself a test: add your own mobile as a contact, press **Text**,
   reply from your phone, and watch it arrive in the Inbox.

Until 10DLC registration is approved (Stage 7, after the site is live),
carriers may filter or block texts to US numbers. Testing with your own
phone is fine; don't send campaigns yet.

## Updating Quickle later

When a new stage is merged into `main`, on the server run:

```bash
/opt/quickle/app/deploy/update.sh
```

It backs up the database, downloads the new version, updates the web server
settings, updates the database and restarts. It takes a minute or two.

## What runs where

- **Caddy** serves the web app and your public website, and gets/renews the HTTPS certificates.
- **Quickle** (one Node.js process, `systemctl status quickle`) runs the API,
  sends texts and processes Telnyx webhooks, even when your computer is off.
- **PostgreSQL** holds all data. Nightly dumps are in `/var/backups/quickle`.
- The firewall allows only SSH (22) and web traffic (80, 443).
- Ubuntu installs security updates automatically.
