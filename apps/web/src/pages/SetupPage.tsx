import { useState, type FormEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { PASSWORD_MIN_LENGTH } from "@quickle/shared";
import { api } from "../lib/api";
import { AuthLayout } from "../layout/AuthLayout";
import { Alert, Button, Checkbox, Field, Input } from "../ui";
import { RecoveryCodesPanel } from "./RecoveryCodesPanel";

/** First run only: create the owner account, then save recovery codes. */
export function SetupPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [business, setBusiness] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim() || !business.trim()) return setError("Enter your name and your business name.");
    if (password.length < PASSWORD_MIN_LENGTH) return setError(`Your password needs at least ${PASSWORD_MIN_LENGTH} characters.`);
    if (password !== confirm) return setError("The two passwords don't match.");
    setBusy(true);
    try {
      await api.signUp({ name: name.trim(), email: email.trim(), password });
      await api.updateWorkspace({
        name: business.trim(),
        businessLegalName: business.trim(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "America/New_York",
      });
      const res = await api.regenerateRecoveryCodes(password);
      setCodes(res.codes);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (codes) {
    return (
      <AuthLayout wide title="Save your recovery codes" description="Quickle doesn't use email, so these codes are how you get back in if you're ever locked out.">
        <div className="flex flex-col gap-5">
          <RecoveryCodesPanel codes={codes} email={email} />
          <Checkbox label="I've saved my recovery codes somewhere safe" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
          <Button
            size="lg"
            disabled={!saved}
            className="w-full"
            onClick={async () => {
              await qc.invalidateQueries({ queryKey: ["me"] });
              await navigate({ to: "/" });
            }}
          >
            Continue to Quickle
          </Button>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Set up Quickle" description="Create your owner account. This page works once; after that, sign-up is closed.">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Your name">{(p) => <Input {...p} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="Business name">
          {(p) => <Input {...p} autoComplete="organization" value={business} onChange={(e) => setBusiness(e.target.value)} />}
        </Field>
        <Field label="Email" hint="Used to sign in. Quickle doesn't send email.">
          {(p) => <Input {...p} type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />}
        </Field>
        <Field label="Password" hint={`At least ${PASSWORD_MIN_LENGTH} characters. A short sentence works well.`}>
          {(p) => <Input {...p} type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        <Field label="Confirm password">
          {(p) => <Input {...p} type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
        </Field>
        <Button type="submit" size="lg" loading={busy} className="mt-1 w-full">
          Create account
        </Button>
      </form>
    </AuthLayout>
  );
}
