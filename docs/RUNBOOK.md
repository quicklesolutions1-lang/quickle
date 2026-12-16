# Quickle runbook

Plain-English steps for looking after Quickle. Setting up the server for the
first time is in [DEPLOY.md](DEPLOY.md).

## I forgot my password

1. Go to the sign-in page and choose **Forgot your password?**
2. Enter your email, one of your saved recovery codes and a new password.
3. Sign in. For safety, all devices were signed out and two-step login was
   turned off: turn it back on in **Account → Security**.
4. If you have three or fewer codes left, create a fresh set in
   **Account → Security → Recovery codes** (this cancels the old ones).

## I lost my phone (two-step login)

Same as above: a recovery code resets your password and turns two-step login
off. Then set it up again on your new phone.

## I lost my recovery codes too

Someone with access to the server runs, from the Quickle folder:

```bash
pnpm reset-password you@example.com
```

It asks for a new password, turns two-step login off and signs out every
device. The activity log records it as "Password reset with a recovery code
(server command)". Anyone who can run this already controls the server, so
it adds no new way in.

## I think someone else signed in

1. **Account → Security → Sign out of all devices.**
2. Sign in again and change your password.
3. Check **Account → Activity log** for sign-ins you don't recognise (time and
   IP address are shown).
4. Turn on two-step login if it was off, and create new recovery codes.

## An error shows a reference code

The code (for example `reference 1a2b3c4d`) matches a line in the server log
with the full details. Share it with whoever is helping you; it contains no
private data.

## Update to the newest version

On the server (DigitalOcean → droplet → Console):

```bash
/opt/quickle/app/deploy/update.sh
```

## Is it running? What went wrong?

```bash
systemctl status quickle          # running or not
journalctl -u quickle -n 100      # the last 100 log lines
journalctl -u quickle -f          # follow the log live (Ctrl+C to stop)
systemctl restart quickle         # restart it
```

## Texts aren't arriving in the Inbox

1. **Numbers** page: the Telnyx connection should show three green ticks.
2. In Telnyx, the messaging profile's webhook URL must be exactly the one
   shown on the Numbers page, and the number must be on that profile.
3. Check the log for `Bad signature` (wrong `TELNYX_PUBLIC_KEY`) or
   `isn't a number in Quickle` (add the number on the Numbers page).
Every webhook is saved before it's processed, so nothing is lost while you
fix it: once fixed, waiting ones are retried automatically.

## Texts show "Failed"

The reason is shown under the message. Common ones: the person opted out
(Quickle blocks them for good until they text START), an invalid number,
or carrier filtering before 10DLC registration is approved.

## A campaign isn't sending

Open the campaign. It tells you why:

- **"Waiting for your send schedule"**: today is off, it's outside today's
  hours, or today's limit is used up. It carries on by itself at the next
  open time. Change hours in Automations → Send schedule.
- **Paused, with a reason** (for example the number was removed): fix that,
  then press Resume.
- **Everyone skipped**: nobody in the audience has opted in or texted you
  first. The skipped list on the campaign shows each reason.

Campaigns are sent by the background worker, so they keep going with your
computer off. Texts go out a few at a time, spread across the day's hours.

## A workflow isn't running

1. Open Automations → Workflows. The workflow must say **Active**. Paused or
   Draft workflows start nobody.
2. Open it and look at **Before it can run**: anything listed there (a
   deleted tag, a missing number) has to be fixed, then press Publish changes.
3. Check the **History** tab. A contact marked "Waiting for send hours" is
   waiting for your send schedule to open (Automations → Send schedule). A
   "Skipped" text means that contact can't get texts (no consent, opted out,
   or no phone). A failed run shows the reason under its name.
4. Changes made by a workflow, and contacts already in the workflow, don't
   start it again. That's on purpose, so workflows can't loop.
5. If nothing moves at all, check Quickle is running (see "Is it running?").

## Restore a backup

Nightly backups are in `/var/backups/quickle` (14 days). To restore one
(this replaces everything with the backup's contents):

```bash
systemctl stop quickle
sudo -u postgres pg_restore --clean --if-exists --dbname=quickle /var/backups/quickle/quickle_YYYY-MM-DD_0315.dump
systemctl start quickle
```

## Change a setting (Telnyx keys, web address)

```bash
nano /etc/quickle/quickle.env
systemctl restart quickle
```
