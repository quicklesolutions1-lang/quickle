import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "../lib/api";
import { AuthLayout } from "../layout/AuthLayout";
import { Alert, Button, Checkbox, Field, Input } from "../ui";

export function TwoStepPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [code, setCode] = useState("");
  const [trust, setTrust] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.verifyTotp(code.replace(/\s/g, ""), trust);
      await qc.invalidateQueries({ queryKey: ["me"] });
      await navigate({ to: "/" });
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? "That code isn't right, or it has expired. Try the newest code." : (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Two-step login" description="Open your authenticator app and enter the 6-digit code for Quickle.">
      <form onSubmit={submit} className="flex flex-col gap-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Code">
          {(p) => (
            <Input
              {...p}
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              maxLength={7}
              placeholder="123456"
              className="text-center font-mono text-lg tracking-[0.3em]"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          )}
        </Field>
        <Checkbox label="Trust this device for 30 days" checked={trust} onChange={(e) => setTrust(e.target.checked)} />
        <Button type="submit" size="lg" loading={busy} className="w-full">
          Verify
        </Button>
        <p className="text-center text-sm text-muted">
          Lost your phone?{" "}
          <Link to="/forgot-password" className="underline underline-offset-4 hover:text-ink">
            Use a recovery code
          </Link>
        </p>
      </form>
    </AuthLayout>
  );
}
