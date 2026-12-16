# 10DLC registration: preparation guide

US carriers only deliver business texts from ordinary 10-digit numbers if the
business and its texting "campaign" are registered (10DLC). Quickle sends
through Telnyx, so registration happens in your Telnyx portal.

**When to submit:** after the Quickle site is live on your domain (Stage 3),
as agreed. Carriers check that your website, privacy policy and opt-in
wording match what you submit, and a rejected review costs another $15. Use
this page now to gather everything, so submitting takes minutes.

Fees below are from Telnyx's
[10DLC fees article](https://support.telnyx.com/en/articles/5634625-10dlc-fees-and-charges)
and requirements from its
[campaign compliance guide](https://support.telnyx.com/en/articles/16256133-10dlc-campaign-compliance-guide),
checked 4 Dec 2026. Telnyx adds no markup.

## Costs

| Item | Cost | When |
|---|---|---|
| Brand registration | $4.50 | Once |
| Campaign review (carrier) | $15 | Each time a campaign is sent for review |
| Marketing (or Mixed) campaign | $10 / month | First 3 months billed up front ($30) |
| Carrier fee per text sent | $0.003 (AT&T, T-Mobile) to $0.0045 (Verizon) | Per segment, on top of Telnyx's price |

Total to get started: about **$49.50**, then $10 a month. (A Low Volume Mixed
campaign is $1.50 a month but capped at very low volume; not suitable for
bulk campaigns.)

## Step 1: gather your business details (now)

Enter these in Quickle under **Account → Business** so they're in one place:

- **Legal business name exactly as on your IRS EIN letter** (CP 575 or 147C).
  A mismatch is the most common reason a brand fails verification.
- EIN (tax ID). Without an EIN you'd register as a *Sole Proprietor*, which
  is limited to one number and low volume.
- Business address, phone, email and website (must be live and about your
  business), plus a sentence on what your business does for the website.
- Business type (LLC, corporation...) and industry.

## Step 2: put these on your website (before submitting)

**Done by Quickle:** your server publishes these pages at your root domain
(see DEPLOY.md, "Your public website"): `/privacy`, `/terms` and the opt-in
form at `/contact`, using the details in Account → Business. Check that the
legal name, email and phone there are right, and fill in "What your business
does". The rules below are what those pages follow.

1. **Privacy policy** for *your* business (not a generic one) that includes:
   - "Information will not be sold or shared with third parties for
     promotional or marketing purposes."
   - "All the above categories exclude text messaging originator opt-in data
     and consent; this information will not be shared with any third parties."
2. **SMS terms** with: program name, what the texts are about, customer care
   contact, "Message frequency may vary", "Message and data rates may apply",
   "Reply STOP to opt out", "Reply HELP for help".
3. **An opt-in point** (a form or text-to-join keyword) whose wording names
   your business, says what texts are for, how often, cost, STOP/HELP, and
   links to the terms and privacy policy. **The SMS checkbox must be optional
   and unticked**, and separate from any email or call consent.

## Step 3: campaign details (draft)

Quickle only sends campaigns and automated marketing to contacts who opted in
or texted you first (decision D4). Describe exactly that; never describe
texting purchased or cold lists.

- **Use case:** Marketing (or Mixed if you'll also send customer-care texts).
- **Description (draft):** "[Business] sends marketing and follow-up text
  messages about its digital marketing services to business owners who have
  opted in through our website form or who texted us first."
- **How people opt in (message flow, draft):** "Contacts opt in on
  [website URL/page] by entering their phone number and ticking an optional,
  unticked checkbox: '[opt-in wording]'. Contacts who text us first receive a
  confirmation with STOP and HELP instructions."
- **Sample messages** (at least 2, under 160 characters, one with opt-out):
  - "Hi {first name}, it's [Name] from [Business]. Want a free audit of your
    Google listing this week? Reply YES and I'll send times. Reply STOP to
    opt out."
  - "[Business]: thanks for reaching out! Here's the case study you asked
    for: [link]. Questions? Just reply. Msg&data rates may apply."
- **Opt-in confirmation:** "[Business]: you're subscribed to texts about our
  marketing services. Msg frequency varies. Msg&data rates may apply. Reply
  HELP for help, STOP to opt out."
- **HELP reply:** "[Business]: for help call [phone] or email [email]. Reply
  STOP to opt out."
- **STOP reply:** "[Business]: you're unsubscribed and won't receive more
  messages."
- Tick "embedded links" only if your samples include a link.

## Step 4: submit (after go-live, Stage 3)

1. Telnyx portal → Messaging → 10DLC → **Brands** → create brand ($4.50).
   Wait for "Verified".
2. **Campaigns** → create campaign with the details above. Telnyx reviews it,
   then carriers do (usually about 3 business days).
3. When approved, assign your Quickle number to the campaign. Numbers are
   usually active within minutes.
4. Tell Claude the brand and campaign IDs; Quickle records them (Stage 7
   adds the Registration screen and automatic status sync).

A campaign with no numbers assigned and no traffic for 15+ days may be
suspended, so assign a number soon after approval.
