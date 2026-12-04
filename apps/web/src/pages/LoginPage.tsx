import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "../lib/api";
import { AuthLayout } from "../layout/AuthLayout";
import { Alert, Button, Field, Input } from "../ui";

export function LoginPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const result = await api.signIn({ email, password });
      if (result.twoFactorRedirect) {
        await navigate({ to: "/login/two-step" });
        return;
      }
      await qc.invalidateQueries({ queryKey: ["me"] });
      await navigate({ to: "/" });
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? "That email and password don't match." : (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Sign in" description="Welcome back to Quickle.">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Email">
          {(p) => <Input {...p} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />}
        </Field>
        <Field label="Password">
          {(p) => (
            <Input {...p} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          )}
        </Field>
        <Button type="submit" size="lg" loading={busy} className="mt-1 w-full">
          Sign in
        </Button>
        <Link to="/forgot-password" className="text-center text-sm text-muted underline-offset-4 hover:text-ink hover:underline">
          Forgot your password?
        </Link>
      </form>
    </AuthLayout>
  );
}
