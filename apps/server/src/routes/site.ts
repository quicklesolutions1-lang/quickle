/**
 * The public business website (home, contact / opt-in form, privacy policy,
 * SMS terms). Carriers review these pages before approving 10DLC texting.
 *
 * Served by the Node server under /site; the web server maps the root domain
 * (quicklemarketing.com) onto it. Wording comes from Account → Business, so the
 * pages always match what is submitted for registration.
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { formatPhone, normalizePhone } from "@quickle/shared";
import { contactNotes, contacts, organizations, withOrg, type OrgTx } from "@quickle/db";
import type { Env } from "../env.js";
import { logContactEvents } from "../lib/contact-events.js";
import { recordConsent } from "./contacts.js";
import { queueOutbound } from "../sms/messaging.js";

type Org = typeof organizations.$inferSelect;

/** The public site's address: the app's address without the leading "app.". */
export function siteUrl(env: Env) {
  const u = new URL(env.APP_URL);
  u.hostname = u.hostname.replace(/^app\./, "");
  return u.origin;
}

const esc = (s: string | null | undefined) =>
  (s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function businessName(org: Org) {
  return org.businessLegalName?.trim() || org.name;
}

/** The exact consent wording on the form's (optional, unticked) SMS checkbox. */
export function smsConsentWording(org: Org) {
  return (
    `Yes, I agree to receive marketing and follow-up text messages from ${businessName(org)} at the phone number provided. ` +
    "Message frequency varies. Message and data rates may apply. Reply HELP for help or STOP to opt out at any time. " +
    "Consent is not a condition of purchase."
  );
}

export function optInConfirmation(org: Org) {
  return `${businessName(org)}: You're subscribed to texts about our marketing services. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out.`;
}

function contactLines(org: Org) {
  const lines: string[] = [];
  if (org.businessAddress) lines.push(esc(org.businessAddress).replace(/\n/g, "<br>"));
  if (org.businessPhone) lines.push(`Phone: <a href="tel:${esc(normalizePhone(org.businessPhone) ?? org.businessPhone)}">${esc(formatPhone(normalizePhone(org.businessPhone)) || org.businessPhone)}</a>`);
  if (org.businessEmail) lines.push(`Email: <a href="mailto:${esc(org.businessEmail)}">${esc(org.businessEmail)}</a>`);
  return lines;
}

function supportText(org: Org) {
  const phone = org.businessPhone ? formatPhone(normalizePhone(org.businessPhone)) || org.businessPhone : null;
  if (org.businessEmail && phone) return `email ${esc(org.businessEmail)} or call ${esc(phone)}`;
  if (org.businessEmail) return `email ${esc(org.businessEmail)}`;
  if (phone) return `call ${esc(phone)}`;
  return "reply HELP to any of our texts";
}

function page(org: Org, title: string, body: string, current: string) {
  const name = esc(businessName(org));
  const nav = [
    ["/", "Home"],
    ["/contact", "Get in touch"],
    ["/privacy", "Privacy policy"],
    ["/terms", "SMS terms"],
  ]
    .map(([href, label]) => `<a href="${href}"${href === current ? ' aria-current="page"' : ""}>${label}</a>`)
    .join("");
  const year = new Date().getFullYear();
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ${name}</title>
<meta name="description" content="${esc(org.businessDescription ?? name)}">
<link rel="stylesheet" href="/style.css">
</head>
<body>
<header class="top"><div class="wrap"><a class="brand" href="/">${name}</a><nav>${nav}</nav></div></header>
<main class="wrap">${body}</main>
<footer><div class="wrap">
<div><strong>${name}</strong><br>${contactLines(org).join("<br>")}</div>
<div class="small">© ${year} ${name}. <a href="/privacy">Privacy policy</a> · <a href="/terms">SMS terms</a></div>
</div></footer>
</body>
</html>`;
}

const CSS = `*{box-sizing:border-box}body{margin:0;font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#111;background:#fff}
a{color:#111}.wrap{max-width:860px;margin:0 auto;padding:0 20px}
.top{border-bottom:1px solid #e5e5e5}.top .wrap{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding-top:16px;padding-bottom:16px}
.brand{font-weight:700;font-size:18px;text-decoration:none}nav{display:flex;flex-wrap:wrap;gap:18px}nav a{text-decoration:none;color:#555;font-size:15px}nav a:hover,nav a[aria-current]{color:#111}
main.wrap{padding-top:48px;padding-bottom:64px}h1{font-size:34px;line-height:1.2;margin:0 0 16px;letter-spacing:-.02em}h2{font-size:20px;margin:32px 0 8px}
.lead{font-size:19px;color:#444;max-width:640px}.btn{display:inline-block;background:#111;color:#fff;border:0;border-radius:8px;padding:12px 20px;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
.btn:hover{background:#333}.muted{color:#666}.small{font-size:13px;color:#666}
form{max-width:560px;display:grid;gap:16px;margin-top:24px}label{font-weight:600;font-size:14px;display:block;margin-bottom:4px}
input[type=text],input[type=tel],input[type=email],textarea{width:100%;padding:10px 12px;border:1px solid #ccc;border-radius:8px;font:inherit}textarea{min-height:110px}
input:focus,textarea:focus{outline:2px solid #111;outline-offset:1px}.row{display:grid;gap:16px;grid-template-columns:1fr 1fr}@media(max-width:560px){.row{grid-template-columns:1fr}h1{font-size:28px}}
.check{display:flex;gap:10px;align-items:flex-start;font-weight:400;font-size:14px;color:#333;background:#f6f6f6;border-radius:8px;padding:12px}.check input{margin-top:4px;flex:none;width:18px;height:18px}
.error{background:#fdecec;color:#8a1c1c;border-radius:8px;padding:10px 12px}.ok{background:#eef7ee;border-radius:8px;padding:16px}.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
footer{border-top:1px solid #e5e5e5;padding:32px 0;font-size:14px;color:#444}footer .wrap{display:flex;flex-wrap:wrap;justify-content:space-between;gap:16px}`;

function homePage(org: Org) {
  const name = esc(businessName(org));
  const about = org.businessDescription
    ? `<p class="lead">${esc(org.businessDescription)}</p>`
    : `<p class="lead">${name} helps local businesses win more customers with online marketing and fast follow-up.</p>`;
  return page(
    org,
    "Home",
    `<h1>${name}</h1>${about}
<p><a class="btn" href="/contact">Get in touch</a></p>
<h2>Text messages</h2>
<p class="muted">If you choose to, you can get text messages from us about our services. We only text people who ask us to, and you can stop at any time by replying STOP. See our <a href="/terms">SMS terms</a> and <a href="/privacy">privacy policy</a>.</p>`,
    "/",
  );
}

interface FormValues {
  firstName?: string;
  lastName?: string;
  businessName?: string;
  phone?: string;
  email?: string;
  message?: string;
  smsConsent?: string;
}

function contactPage(org: Org, values: FormValues = {}, error?: string) {
  const v = (k: keyof FormValues) => esc(values[k]);
  return page(
    org,
    "Get in touch",
    `<h1>Get in touch</h1>
<p class="lead">Tell us a little about you and we'll get back to you.</p>
<form method="post" action="/contact" novalidate>
${error ? `<p class="error" role="alert">${esc(error)}</p>` : ""}
<div class="row">
<div><label for="firstName">First name</label><input id="firstName" name="firstName" type="text" autocomplete="given-name" maxlength="100" required value="${v("firstName")}"></div>
<div><label for="lastName">Last name</label><input id="lastName" name="lastName" type="text" autocomplete="family-name" maxlength="100" value="${v("lastName")}"></div>
</div>
<div><label for="businessName">Business name (optional)</label><input id="businessName" name="businessName" type="text" autocomplete="organization" maxlength="200" value="${v("businessName")}"></div>
<div class="row">
<div><label for="phone">Mobile phone</label><input id="phone" name="phone" type="tel" autocomplete="tel" maxlength="40" value="${v("phone")}"></div>
<div><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" maxlength="254" value="${v("email")}"></div>
</div>
<div><label for="message">How can we help? (optional)</label><textarea id="message" name="message" maxlength="2000">${v("message")}</textarea></div>
<label class="check"><input type="checkbox" name="smsConsent" value="yes"${values.smsConsent === "yes" ? " checked" : ""}><span>${esc(smsConsentWording(org))} See our <a href="/terms">SMS terms</a> and <a href="/privacy">privacy policy</a>.</span></label>
<div class="hp" aria-hidden="true"><label for="website">Leave this empty</label><input id="website" name="website" type="text" tabindex="-1" autocomplete="off"></div>
<div><button class="btn" type="submit">Send</button></div>
<p class="small">Ticking the box is optional. We'll still get back to you without it, by email or phone.</p>
</form>`,
    "/contact",
  );
}

function thanksPage(org: Org, subscribed: boolean) {
  return page(
    org,
    "Thanks",
    `<h1>Thanks, we got it</h1>
<div class="ok"><p>We'll be in touch soon.</p>${
      subscribed ? "<p>You're subscribed to our texts, and you'll get a text confirming it. Reply STOP at any time to stop.</p>" : ""
    }</div>
<p><a href="/">Back to home</a></p>`,
    "/contact",
  );
}

function privacyPage(org: Org, url: string) {
  const name = esc(businessName(org));
  return page(
    org,
    "Privacy policy",
    `<h1>Privacy policy</h1>
<p class="muted">This policy explains how ${name} ("we", "us") collects and uses your information when you visit ${esc(url)} or contact us.</p>
<h2>What we collect</h2>
<p>When you fill in our contact form or text us, we collect the details you give us: your name, business name, phone number, email address and your message. If you agree to receive text messages, we also keep a record of that consent: the date and time, the wording you agreed to, and the device's internet address.</p>
<h2>How we use it</h2>
<p>We use your information to reply to you, to provide and tell you about our services, and, only if you opted in, to send you text messages. We keep a history of the messages we exchange with you.</p>
<h2>Sharing</h2>
<p>Information will not be sold or shared with third parties for promotional or marketing purposes. We share information only with service providers that help us run our business (for example, our text-messaging provider), and only to deliver our services to you.</p>
<p><strong>All the above categories exclude text messaging originator opt-in data and consent; this information will not be shared with any third parties.</strong></p>
<h2>Text messages</h2>
<p>You can stop text messages at any time by replying STOP. Reply HELP for help. Details are in our <a href="/terms">SMS terms</a>.</p>
<h2>How long we keep it</h2>
<p>We keep your information for as long as we work with you, or as long as we need it for our records and legal obligations. Records of your text-message consent and opt-outs are kept so we can respect your choices.</p>
<h2>Security</h2>
<p>Your information is stored on secured servers with encrypted connections, and access is limited to us.</p>
<h2>Your choices</h2>
<p>You can ask us to see, correct or delete your information, or to stop contacting you. To do so, ${supportText(org)}.</p>
<h2>Changes</h2>
<p>If we change this policy, we'll post the new version on this page.</p>`,
    "/privacy",
  );
}

function termsPage(org: Org) {
  const name = esc(businessName(org));
  return page(
    org,
    "SMS terms",
    `<h1>SMS terms</h1>
<h2>Program</h2>
<p><strong>${name} text messages.</strong> When you opt in, you'll get marketing and follow-up text messages from ${name} about our marketing services, such as offers, appointment times and replies to your questions.</p>
<h2>How you opt in</h2>
<p>You opt in by ticking the optional text-message box on our <a href="/contact">contact form</a>, or by texting us first. Consent is not a condition of purchase.</p>
<h2>Frequency and cost</h2>
<p>Message frequency may vary. Message and data rates may apply, depending on your mobile plan.</p>
<h2>Stopping messages</h2>
<p>Reply <strong>STOP</strong> to any message to opt out. You'll get one message confirming you're unsubscribed, and no more after that. Reply <strong>START</strong> to subscribe again.</p>
<h2>Help</h2>
<p>Reply <strong>HELP</strong> to any message for help, or ${supportText(org)}.</p>
<h2>Carriers</h2>
<p>Mobile carriers are not liable for delayed or undelivered messages.</p>
<h2>Privacy</h2>
<p>See our <a href="/privacy">privacy policy</a>. Your phone number and text-message consent are never shared with third parties for their marketing.</p>`,
    "/terms",
  );
}

/** The workspace the public site belongs to: Quickle has one workspace today. */
async function siteOrg(app: FastifyInstance): Promise<Org | null> {
  // System lookup (before any workspace is known).
  const [org] = await app.ctx.db.select().from(organizations).orderBy(asc(organizations.createdAt)).limit(1);
  return org ?? null;
}

function html(reply: FastifyReply, body: string, code = 200) {
  return reply.code(code).header("content-type", "text/html; charset=utf-8").header("cache-control", "no-store").send(body);
}

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** Save a form submission: a contact (new or matched by phone/email), the message as a note, and consent if given. */
export async function saveSubmission(
  tx: OrgTx,
  org: Org,
  input: { firstName: string; lastName: string; businessName: string; phone: string | null; email: string | null; message: string; smsConsent: boolean },
  proof: { url: string; ip: string; userAgent: string; at: Date },
) {
  let [contact] = input.phone
    ? await tx.select().from(contacts).where(and(eq(contacts.phone, input.phone), isNull(contacts.deletedAt)))
    : await tx.select().from(contacts).where(and(eq(contacts.email, input.email!), isNull(contacts.deletedAt))).limit(1);
  if (!contact && input.phone && input.email) {
    // Same person, already saved by email without a phone.
    [contact] = await tx.select().from(contacts).where(and(eq(contacts.email, input.email), isNull(contacts.phone), isNull(contacts.deletedAt))).limit(1);
  }
  if (contact) {
    // Fill in blanks only; never overwrite what you've already recorded.
    const fill: Partial<typeof contacts.$inferInsert> = {};
    if (!contact.firstName && input.firstName) fill.firstName = input.firstName;
    if (!contact.lastName && input.lastName) fill.lastName = input.lastName;
    if (!contact.businessName && input.businessName) fill.businessName = input.businessName;
    if (!contact.email && input.email) fill.email = input.email;
    if (!contact.phone && input.phone) fill.phone = input.phone;
    if (Object.keys(fill).length) {
      await tx.update(contacts).set(fill).where(eq(contacts.id, contact.id));
      await logContactEvents(tx, org.id, null, [contact.id], "contact.updated", { fields: Object.keys(fill), via: "website" });
    }
    await logContactEvents(tx, org.id, null, [contact.id], "contact.form_submitted", {});
  } else {
    [contact] = await tx
      .insert(contacts)
      .values({
        orgId: org.id,
        firstName: input.firstName || null,
        lastName: input.lastName || null,
        businessName: input.businessName || null,
        phone: input.phone,
        email: input.email,
        source: "Website form",
      })
      .returning();
    await logContactEvents(tx, org.id, null, [contact!.id], "contact.created", { via: "website" });
  }
  if (input.message) {
    await tx.insert(contactNotes).values({ orgId: org.id, contactId: contact!.id, body: `Message from the website form:\n${input.message}` });
  }
  let subscribed = false;
  if (input.smsConsent && input.phone) {
    await recordConsent(tx, org.id, null, [contact!.id], {
      status: "opted_in",
      method: "web_form",
      source: "Website form",
      wording: smsConsentWording(org),
      evidence: `Ticked the SMS box on ${proof.url} on ${proof.at.toISOString()} from IP ${proof.ip} (${proof.userAgent.slice(0, 120) || "unknown browser"})`,
    });
    subscribed = true;
    try {
      await tx.transaction((inner) =>
        queueOutbound(inner, { orgId: org.id, contactId: contact!.id, body: optInConfirmation(org), source: "auto_reply", userId: null }),
      );
    } catch {
      // No active number yet: the opt-in is still recorded.
    }
  }
  return { contactId: contact!.id, subscribed };
}

export async function siteRoutes(app: FastifyInstance) {
  const { env } = app.ctx;
  const url = siteUrl(env);

  // Plain HTML forms post url-encoded bodies (only accepted on these pages).
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 20_000 }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });

  app.get("/site/style.css", async (_req, reply) =>
    reply.header("content-type", "text/css; charset=utf-8").header("cache-control", "public, max-age=3600").send(CSS),
  );

  const pages: Record<string, (org: Org) => string> = {
    "/site/": homePage,
    "/site": homePage,
    "/site/contact": (org) => contactPage(org),
    "/site/privacy": (org) => privacyPage(org, url),
    "/site/terms": termsPage,
  };
  for (const [path, render] of Object.entries(pages)) {
    app.get(path, async (_req, reply) => {
      const org = await siteOrg(app);
      if (!org) return html(reply, "<!doctype html><title>Coming soon</title><p>Coming soon.</p>", 503);
      return html(reply, render(org));
    });
  }

  app.post(
    "/site/contact",
    { config: { rateLimit: { max: env.RATE_LIMIT === "on" ? 5 : 1_000_000, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const org = await siteOrg(app);
      if (!org) return html(reply, "<!doctype html><title>Coming soon</title><p>Coming soon.</p>", 503);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const values: FormValues = {
        firstName: clean(body.firstName, 100),
        lastName: clean(body.lastName, 100),
        businessName: clean(body.businessName, 200),
        phone: clean(body.phone, 40),
        email: clean(body.email, 254).toLowerCase(),
        message: clean(body.message, 2000),
        smsConsent: body.smsConsent === "yes" ? "yes" : undefined,
      };
      // Bots fill in the hidden field; pretend it worked.
      if (clean(body.website, 200)) return html(reply, thanksPage(org, false));

      const phone = values.phone ? normalizePhone(values.phone) : null;
      const emailOk = !values.email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email);
      let error: string | null = null;
      if (!values.firstName) error = "Please enter your first name.";
      else if (values.phone && !phone) error = "That phone number doesn't look right. Use a 10-digit US number.";
      else if (!emailOk) error = "That email address doesn't look right.";
      else if (!phone && !values.email) error = "Please give us a phone number or an email address so we can reply.";
      else if (values.smsConsent && !phone) error = "To get text messages, please enter your mobile phone number.";
      if (error) return html(reply, contactPage(org, values, error), 400);

      const result = await withOrg(app.ctx.db, org.id, (tx) =>
        saveSubmission(
          tx,
          org,
          {
            firstName: values.firstName!,
            lastName: values.lastName ?? "",
            businessName: values.businessName ?? "",
            phone,
            email: values.email || null,
            message: values.message ?? "",
            smsConsent: values.smsConsent === "yes",
          },
          { url: `${url}/contact`, ip: req.ip, userAgent: String(req.headers["user-agent"] ?? ""), at: new Date() },
        ),
      );
      if (result.subscribed) app.messaging.kick();
      return html(reply, thanksPage(org, result.subscribed));
    },
  );
}
