# Quickle runbook

Plain-English steps for looking after Quickle. Server setup and deploys are
added in Stage 3.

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
