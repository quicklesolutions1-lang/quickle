import { useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { PASSWORD_MIN_LENGTH } from "@quickle/shared";
import { api } from "../lib/api";
import { AuthLayout } from "../layout/AuthLayout";
import { Alert, Button, Field, Input } from "../ui";

export function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<number | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < PASSWORD_MIN_LENGTH) return setError(`Your new password needs at least ${PASSWORD_MIN_LENGTH} characters.`);
    if (password !== confirm) return setError("The two passwords don't match.");
    setBusy(true);
    try {
      const res = await api.recover({ email, code, newPassword: password });
      setDone(res.recoveryCodesRemaining);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (done !== null) {
    return (
      <AuthLayout title="Password reset">
        <div className="flex flex-col gap-4">
          <Alert tone="success" title="You can sign in with your new password.">
            For safety, every device was signed out and two-step login was turned off. Turn it back on from Account → Security.
          </Alert>
          {done <= 3 && (
            <Alert tone="warning">
              You have {done} recovery code{done === 1 ? "" : "s"} left. Create a fresh set from Account → Security after you sign in.
            </Alert>
          )}
          <Link to="/login" className="inline-flex h-11 items-center justify-center rounded-md bg-ink text-sm font-medium text-paper hover:bg-ink-soft">
            Go to sign in
          </Link>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Reset your password" description="Use one of the recovery codes you saved when you set up Quickle. Each code works once.">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Email">
          {(p) => <Input {...p} type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />}
        </Field>
        <Field label="Recovery code" hint="Looks like ABCDE-FGHJK.">
          {(p) => (
            <Input {...p} autoComplete="off" spellCheck={false} className="font-mono uppercase tracking-wider" value={code} onChange={(e) => setCode(e.target.value)} />
          )}
        </Field>
        <Field label="New password" hint={`At least ${PASSWORD_MIN_LENGTH} characters. A short sentence works well.`}>
          {(p) => <Input {...p} type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        <Field label="Confirm new password">
          {(p) => <Input {...p} type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
        </Field>
        <Button type="submit" size="lg" loading={busy} className="w-full">
          Reset password
        </Button>
        <Link to="/login" className="text-center text-sm text-muted underline-offset-4 hover:text-ink hover:underline">
          Back to sign in
        </Link>
      </form>
    </AuthLayout>
  );
}
