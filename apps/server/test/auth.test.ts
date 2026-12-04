import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "@quickle/db";
import { OWNER, cookiesFrom, freshDatabase, get, makeApp, post, signIn, signUpOwner, totp } from "./helpers.js";

let db: Database;
let pool: { end(): Promise<void> };
let app: Awaited<ReturnType<typeof makeApp>>;

beforeAll(async () => {
  ({ db, pool } = await freshDatabase());
  app = await makeApp(db);
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

describe("first-run setup and sign-up", () => {
  it("reports that setup is needed before any account exists", async () => {
    const res = await get(app, "/api/setup-status");
    expect(res.json()).toEqual({ needsSetup: true });
  });

  it("creates the owner account and its workspace on the first sign-up", async () => {
    const cookie = await signUpOwner(app);
    const me = await get(app, "/api/me", cookie);
    expect(me.statusCode).toBe(200);
    expect(me.json().user.email).toBe(OWNER.email);
    expect(me.json().role).toBe("owner");
    expect(me.json().workspace.name).toBe("My workspace");
    expect((await get(app, "/api/setup-status")).json()).toEqual({ needsSetup: false });
  });

  it("refuses every later sign-up", async () => {
    const res = await post(app, "/api/auth/sign-up/email", { name: "Intruder", email: "x@example.com", password: "another long password" });
    expect(res.statusCode).toBe(403);
    expect((await signIn(app, "x@example.com", "another long password")).res.statusCode).toBe(401);
  });

  it("rejects passwords shorter than 12 characters", async () => {
    const { cookie } = await signIn(app, OWNER.email, OWNER.password);
    const res = await post(app, "/api/auth/change-password", { currentPassword: OWNER.password, newPassword: "short" }, cookie);
    expect(res.statusCode).toBe(400);
  });
});

describe("login and logout", () => {
  it("rejects a wrong password", async () => {
    const { res } = await signIn(app, OWNER.email, "wrong password!!");
    expect(res.statusCode).toBe(401);
  });

  it("signs in, keeps the session in a secure HTTP-only cookie, and signs out", async () => {
    const { res, cookie } = await signIn(app, OWNER.email, OWNER.password);
    expect(res.statusCode).toBe(200);
    const setCookie = String(res.headers["set-cookie"]);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect((await get(app, "/api/me", cookie)).statusCode).toBe(200);

    const out = await post(app, "/api/auth/sign-out", {}, cookie);
    expect(out.statusCode).toBe(200);
    // The old cookie no longer works, even if someone kept a copy.
    expect((await get(app, "/api/me", cookie)).statusCode).toBe(401);
  });

  it("signs out every device", async () => {
    const a = await signIn(app, OWNER.email, OWNER.password);
    const b = await signIn(app, OWNER.email, OWNER.password);
    expect((await post(app, "/api/auth/revoke-sessions", {}, a.cookie)).statusCode).toBe(200);
    expect((await get(app, "/api/me", a.cookie)).statusCode).toBe(401);
    expect((await get(app, "/api/me", b.cookie)).statusCode).toBe(401);
  });

  it("requires a session for private endpoints", async () => {
    for (const url of ["/api/me", "/api/workspace", "/api/activity"]) {
      expect((await get(app, url)).statusCode).toBe(401);
    }
  });
});

describe("security checks on requests", () => {
  it("blocks changes that don't come from Quickle's own pages", async () => {
    const { cookie } = await signIn(app, OWNER.email, OWNER.password);
    const res = await app.inject({
      method: "PATCH",
      url: "/api/workspace",
      payload: { name: "Hacked", timeZone: "UTC" },
      headers: { cookie, origin: "https://evil.example", "content-type": "application/json" },
    });
    expect(res.statusCode).toBe(403);
    const noOrigin = await app.inject({
      method: "PATCH",
      url: "/api/workspace",
      payload: { name: "Hacked", timeZone: "UTC" },
      headers: { cookie, "content-type": "application/json" },
    });
    expect(noOrigin.statusCode).toBe(403);
    expect((await get(app, "/api/workspace", cookie)).json().name).not.toBe("Hacked");
  });

  it("sends security headers", async () => {
    const res = await get(app, "/api/health");
    expect(res.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("validates input and returns a plain message", async () => {
    const { cookie } = await signIn(app, OWNER.email, OWNER.password);
    const res = await app.inject({
      method: "PATCH",
      url: "/api/workspace",
      payload: { name: "", timeZone: "Mars/Olympus" },
      headers: { cookie, origin: "http://localhost:5173", "content-type": "application/json" },
    });
    expect(res.statusCode).toBe(400);
    expect(typeof res.json().error).toBe("string");
  });
});

describe("recovery codes and password recovery", () => {
  let codes: string[] = [];
  let password = OWNER.password;

  it("needs the current password to create codes", async () => {
    const { cookie } = await signIn(app, OWNER.email, password);
    const bad = await post(app, "/api/account/recovery-codes", { password: "not my password" }, cookie);
    expect(bad.statusCode).toBe(400);
    const res = await post(app, "/api/account/recovery-codes", { password }, cookie);
    expect(res.statusCode).toBe(200);
    codes = res.json().codes;
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[2-9A-HJKMNP-Z]{5}-[2-9A-HJKMNP-Z]{5}$/);
    expect((await get(app, "/api/me", cookie)).json().recoveryCodesRemaining).toBe(10);
  });

  it("stores only hashes of the codes", async () => {
    const { rows } = await (db as any).$client.query("select code_hash from recovery_codes");
    const hashes = rows.map((r: { code_hash: string }) => r.code_hash);
    for (const c of codes) {
      expect(hashes).not.toContain(c);
      expect(hashes).not.toContain(c.replace("-", ""));
    }
  });

  it("rejects a wrong code", async () => {
    const res = await post(app, "/api/account/recover", { email: OWNER.email, code: "AAAAA-AAAAA", newPassword: "a brand new password" });
    expect(res.statusCode).toBe(400);
  });

  it("resets the password with a valid code and signs out every device", async () => {
    const before = await signIn(app, OWNER.email, password);
    const newPassword = "recovered password 123";
    // Lower case and without the dash still works.
    const res = await post(app, "/api/account/recover", { email: OWNER.email, code: codes[0]!.toLowerCase().replace("-", " "), newPassword });
    expect(res.statusCode).toBe(200);
    expect(res.json().recoveryCodesRemaining).toBe(9);
    expect((await get(app, "/api/me", before.cookie)).statusCode).toBe(401);
    expect((await signIn(app, OWNER.email, password)).res.statusCode).toBe(401);
    expect((await signIn(app, OWNER.email, newPassword)).res.statusCode).toBe(200);
    password = newPassword;
  });

  it("never accepts the same code twice", async () => {
    const res = await post(app, "/api/account/recover", { email: OWNER.email, code: codes[0], newPassword: "yet another password" });
    expect(res.statusCode).toBe(400);
  });

  it("old codes stop working when new ones are created", async () => {
    const { cookie } = await signIn(app, OWNER.email, password);
    await post(app, "/api/account/recovery-codes", { password }, cookie);
    const res = await post(app, "/api/account/recover", { email: OWNER.email, code: codes[1], newPassword: "yet another password" });
    expect(res.statusCode).toBe(400);
  });

  // Keep the shared owner password in sync for later tests.
  it("restores the original password", async () => {
    const { cookie } = await signIn(app, OWNER.email, password);
    const res = await post(app, "/api/auth/change-password", { currentPassword: password, newPassword: OWNER.password }, cookie);
    expect(res.statusCode).toBe(200);
  });
});

describe("two-step login", () => {
  let secret = "";

  it("turns on only after a correct code from the authenticator app", async () => {
    const { cookie } = await signIn(app, OWNER.email, OWNER.password);
    const enable = await post(app, "/api/auth/two-factor/enable", { password: OWNER.password }, cookie);
    expect(enable.statusCode).toBe(200);
    const uri = new URL(enable.json().totpURI);
    secret = uri.searchParams.get("secret")!;
    expect(secret).toBeTruthy();

    // Not on yet: signing in still needs only the password.
    expect((await get(app, "/api/me", cookie)).json().user.twoFactorEnabled).toBe(false);

    const wrong = await post(app, "/api/auth/two-factor/verify-totp", { code: "000000" }, cookie);
    expect(wrong.statusCode).toBe(401);
    const verify = await post(app, "/api/auth/two-factor/verify-totp", { code: totp(secret) }, cookie);
    expect(verify.statusCode).toBe(200);
    const after = cookiesFrom(verify, cookie);
    expect((await get(app, "/api/me", after)).json().user.twoFactorEnabled).toBe(true);
  });

  it("asks for the code after the password, and only then signs in", async () => {
    const { res, cookie } = await signIn(app, OWNER.email, OWNER.password);
    expect(res.statusCode).toBe(200);
    expect(res.json().twoFactorRedirect).toBe(true);
    // The password alone does not give a session.
    expect((await get(app, "/api/me", cookie)).statusCode).toBe(401);

    const bad = await post(app, "/api/auth/two-factor/verify-totp", { code: "123456" }, cookie);
    expect(bad.statusCode).toBe(401);
    const ok = await post(app, "/api/auth/two-factor/verify-totp", { code: totp(secret) }, cookie);
    expect(ok.statusCode).toBe(200);
    expect((await get(app, "/api/me", cookiesFrom(ok, cookie))).statusCode).toBe(200);
  });

  it("a recovery code resets the password and turns two-step login off (lost phone)", async () => {
    // Sign in fully to create codes.
    const first = await signIn(app, OWNER.email, OWNER.password);
    const ok = await post(app, "/api/auth/two-factor/verify-totp", { code: totp(secret) }, first.cookie);
    const cookie = cookiesFrom(ok, first.cookie);
    const codes: string[] = (await post(app, "/api/account/recovery-codes", { password: OWNER.password }, cookie)).json().codes;

    const res = await post(app, "/api/account/recover", { email: OWNER.email, code: codes[3], newPassword: OWNER.password });
    expect(res.statusCode).toBe(200);
    const again = await signIn(app, OWNER.email, OWNER.password);
    expect(again.res.json().twoFactorRedirect).toBeUndefined();
    expect((await get(app, "/api/me", again.cookie)).json().user.twoFactorEnabled).toBe(false);
  });
});

describe("activity log", () => {
  it("records security events in plain terms", async () => {
    const { cookie } = await signIn(app, OWNER.email, OWNER.password);
    const res = await get(app, "/api/activity?limit=100", cookie);
    expect(res.statusCode).toBe(200);
    const actions = new Set(res.json().entries.map((e: { action: string }) => e.action));
    for (const a of [
      "account.created",
      "auth.sign_in",
      "auth.sign_in_failed",
      "auth.sign_out",
      "auth.sign_out_everywhere",
      "auth.password_changed",
      "auth.password_recovered",
      "auth.recovery_codes_generated",
      "auth.two_factor_enabled",
    ]) {
      expect(actions, a).toContain(a);
    }
  });
});

describe("brute-force protection", () => {
  it("blocks repeated wrong passwords", async () => {
    const limited = await makeApp(db, { RATE_LIMIT: "on" });
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) {
      const r = await limited.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        payload: { email: OWNER.email, password: `wrong-${i}-password` },
        headers: { origin: "http://localhost:5173", "content-type": "application/json" },
      });
      statuses.push(r.statusCode);
    }
    await limited.close();
    expect(statuses).toContain(429);
  });

  it("limits recovery-code guesses", async () => {
    const limited = await makeApp(db, { RATE_LIMIT: "on" });
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) {
      const r = await limited.inject({
        method: "POST",
        url: "/api/account/recover",
        payload: { email: OWNER.email, code: "BBBBB-BBBBB", newPassword: "whatever whatever" },
        headers: { origin: "http://localhost:5173", "content-type": "application/json" },
      });
      statuses.push(r.statusCode);
    }
    await limited.close();
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThan(0);
  });
});
