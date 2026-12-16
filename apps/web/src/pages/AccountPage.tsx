import { useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { History, KeyRound, ShieldCheck } from "lucide-react";
import { ACTIVITY_LABELS, PASSWORD_MIN_LENGTH, type Me } from "@quickle/shared";
import { api, ApiError } from "../lib/api";
import { cn } from "../lib/cn";
import { meQuery } from "../lib/query";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingState,
  PageHeader,
  Select,
  Table,
  Td,
  Textarea,
  Th,
  THead,
  Tr,
} from "../ui";
import { RecoveryCodesPanel } from "./RecoveryCodesPanel";

const TABS = [
  { key: "profile", label: "Profile" },
  { key: "security", label: "Security" },
  { key: "business", label: "Business" },
  { key: "activity", label: "Activity log" },
] as const;

export function AccountPage() {
  const { tab = "profile" } = useSearch({ from: "/app/account" });
  const { data: me } = useQuery({ ...meQuery, queryFn: api.me });
  if (!me) return <LoadingState />;

  return (
    <>
      <PageHeader title="Account" description="Your profile, security, business details and activity." />
      <nav aria-label="Account sections" className="mb-6 flex gap-1 overflow-x-auto border-b border-line">
        {TABS.map((t) => (
          <Link
            key={t.key}
            to="/account"
            search={{ tab: t.key }}
            aria-current={tab === t.key ? "page" : undefined}
            className={cn(
              "-mb-px border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap",
              tab === t.key ? "border-ink text-ink" : "border-transparent text-muted hover:text-ink",
            )}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      {tab === "profile" && <ProfileSection me={me} />}
      {tab === "security" && <SecuritySection me={me} />}
      {tab === "business" && <BusinessSection me={me} />}
      {tab === "activity" && <ActivitySection me={me} />}
    </>
  );
}

function useRefreshMe() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["me"] });
}

/* ------------------------------- Profile -------------------------------- */

function ProfileSection({ me }: { me: Me }) {
  const refresh = useRefreshMe();
  const [name, setName] = useState(me.user.name);
  const [status, setStatus] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      if (!name.trim()) throw new Error("Enter your name.");
      await api.updateName(name.trim());
      await refresh();
      setStatus({ tone: "success", text: "Profile saved." });
    } catch (err) {
      setStatus({ tone: "danger", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="max-w-2xl">
      <CardHeader title="Profile" description="You are the owner of this Quickle workspace." />
      <CardBody>
        <form onSubmit={submit} className="flex flex-col gap-4">
          {status && <Alert tone={status.tone}>{status.text}</Alert>}
          <Field label="Name">{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
          <Field label="Email" hint="Your sign-in email.">
            {(p) => <Input {...p} value={me.user.email} disabled readOnly />}
          </Field>
          <div>
            <Button type="submit" loading={busy}>
              Save profile
            </Button>
          </div>
        </form>
      </CardBody>
    </Card>
  );
}

/* ------------------------------- Security ------------------------------- */

function SecuritySection({ me }: { me: Me }) {
  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <PasswordCard />
      <TwoStepCard me={me} />
      <RecoveryCodesCard me={me} />
      <SessionsCard />
    </div>
  );
}

function PasswordCard() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [status, setStatus] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setStatus(null);
    if (next.length < PASSWORD_MIN_LENGTH) return setStatus({ tone: "danger", text: `Your new password needs at least ${PASSWORD_MIN_LENGTH} characters.` });
    if (next !== confirm) return setStatus({ tone: "danger", text: "The two new passwords don't match." });
    setBusy(true);
    try {
      await api.changePassword(current, next);
      setCurrent("");
      setNext("");
      setConfirm("");
      setStatus({ tone: "success", text: "Password changed. Other devices were signed out." });
    } catch (err) {
      const msg = err instanceof ApiError && (err.status === 400 || err.status === 401) ? "Your current password isn't right." : (err as Error).message;
      setStatus({ tone: "danger", text: msg });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader title="Password" description="Changing it signs out every other device." />
      <CardBody>
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          {status && <Alert tone={status.tone}>{status.text}</Alert>}
          <Field label="Current password">
            {(p) => <Input {...p} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />}
          </Field>
          <Field label="New password" hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}>
            {(p) => <Input {...p} type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />}
          </Field>
          <Field label="Confirm new password">
            {(p) => <Input {...p} type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
          </Field>
          <div>
            <Button type="submit" loading={busy}>
              Change password
            </Button>
          </div>
        </form>
      </CardBody>
    </Card>
  );
}

function TwoStepCard({ me }: { me: Me }) {
  const refresh = useRefreshMe();
  const [open, setOpen] = useState<"enable" | "disable" | null>(null);
  const [password, setPassword] = useState("");
  const [uri, setUri] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const enabled = me.user.twoFactorEnabled;
  const secret = useMemo(() => (uri ? new URL(uri).searchParams.get("secret") : null), [uri]);

  function close() {
    setOpen(null);
    setPassword("");
    setUri(null);
    setCode("");
    setError(null);
  }

  async function run(fn: () => Promise<void>) {
    setError(null);
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof ApiError && (err.status === 400 || err.status === 401) ? "That isn't right. Please check and try again." : (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader
        title="Two-step login"
        description="After your password, Quickle asks for a code from an authenticator app on your phone (Google Authenticator, 1Password, Authy...)."
        action={enabled ? <Badge tone="success">On</Badge> : <Badge tone="warning">Off</Badge>}
      />
      <CardBody>
        {enabled ? (
          <Button variant="secondary" onClick={() => setOpen("disable")}>
            Turn off two-step login
          </Button>
        ) : (
          <Button onClick={() => setOpen("enable")}>
            <ShieldCheck size={16} /> Turn on two-step login
          </Button>
        )}
      </CardBody>

      <Dialog
        open={open === "enable"}
        onOpenChange={(o) => !o && close()}
        title={uri ? "Scan this code with your authenticator app" : "Turn on two-step login"}
        description={uri ? "Then type the 6-digit code it shows to finish." : "Enter your password to continue."}
        footer={
          uri ? (
            <Button
              loading={busy}
              onClick={() =>
                run(async () => {
                  await api.verifyTotp(code.replace(/\s/g, ""), false);
                  await refresh();
                  close();
                })
              }
            >
              Verify and turn on
            </Button>
          ) : (
            <Button
              loading={busy}
              onClick={() =>
                run(async () => {
                  const res = await api.enableTwoFactor(password);
                  setUri(res.totpURI);
                })
              }
            >
              Continue
            </Button>
          )
        }
      >
        <div className="flex flex-col gap-4">
          {error && <Alert tone="danger">{error}</Alert>}
          {uri ? (
            <>
              <div className="flex justify-center rounded-md border border-line bg-paper p-4">
                <QRCodeSVG value={uri} size={176} />
              </div>
              <p className="text-center text-xs text-muted">
                Can't scan? Enter this key instead:
                <br />
                <code data-testid="totp-secret" className="mt-1 inline-block font-mono text-sm break-all text-ink">
                  {secret}
                </code>
              </p>
              <Field label="6-digit code">
                {(p) => (
                  <Input {...p} inputMode="numeric" autoComplete="one-time-code" className="text-center font-mono tracking-[0.3em]" value={code} onChange={(e) => setCode(e.target.value)} />
                )}
              </Field>
            </>
          ) : (
            <Field label="Password">
              {(p) => <Input {...p} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
            </Field>
          )}
        </div>
      </Dialog>

      <Dialog
        open={open === "disable"}
        onOpenChange={(o) => !o && close()}
        title="Turn off two-step login?"
        description="Your account will be protected by your password only."
        footer={
          <>
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={busy}
              onClick={() =>
                run(async () => {
                  await api.disableTwoFactor(password);
                  await refresh();
                  close();
                })
              }
            >
              Turn off
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {error && <Alert tone="danger">{error}</Alert>}
          <Field label="Password">
            {(p) => <Input {...p} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
          </Field>
        </div>
      </Dialog>
    </Card>
  );
}

function RecoveryCodesCard({ me }: { me: Me }) {
  const refresh = useRefreshMe();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const left = me.recoveryCodesRemaining;

  function close() {
    setOpen(false);
    setPassword("");
    setCodes(null);
    setError(null);
  }

  return (
    <Card>
      <CardHeader
        title="Recovery codes"
        description="One-time codes that let you reset your password (and get past two-step login) if you're locked out."
        action={<Badge tone={left === 0 ? "danger" : left <= 3 ? "warning" : "neutral"}>{left} left</Badge>}
      />
      <CardBody className="flex flex-col gap-3">
        {left === 0 && <Alert tone="danger">You have no recovery codes. Create a new set now.</Alert>}
        <div>
          <Button variant="secondary" onClick={() => setOpen(true)}>
            <KeyRound size={16} /> Create new codes
          </Button>
        </div>
      </CardBody>
      <Dialog
        open={open}
        onOpenChange={(o) => !o && close()}
        title={codes ? "Your new recovery codes" : "Create new recovery codes"}
        description={codes ? undefined : "Your old codes will stop working. Enter your password to continue."}
        footer={
          codes ? (
            <Button onClick={close}>I've saved them</Button>
          ) : (
            <Button
              loading={busy}
              onClick={async () => {
                setError(null);
                setBusy(true);
                try {
                  const res = await api.regenerateRecoveryCodes(password);
                  setCodes(res.codes);
                  await refresh();
                } catch (err) {
                  setError((err as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Create codes
            </Button>
          )
        }
      >
        {codes ? (
          <RecoveryCodesPanel codes={codes} email={me.user.email} />
        ) : (
          <div className="flex flex-col gap-4">
            {error && <Alert tone="danger">{error}</Alert>}
            <Field label="Password">
              {(p) => <Input {...p} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
            </Field>
          </div>
        )}
      </Dialog>
    </Card>
  );
}

function SessionsCard() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Card>
      <CardHeader title="Signed-in devices" description="Lost a laptop or used a shared computer? Sign out everywhere, including here." />
      <CardBody>
        <Button variant="secondary" onClick={() => setOpen(true)}>
          Sign out of all devices
        </Button>
      </CardBody>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Sign out of all devices?"
        description="Every browser signed in to Quickle, including this one, will need to sign in again."
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={busy}
              onClick={async () => {
                setBusy(true);
                await api.signOutEverywhere().catch(() => undefined);
                qc.clear();
                await navigate({ to: "/login" });
              }}
            >
              Sign out everywhere
            </Button>
          </>
        }
      />
    </Card>
  );
}

/* ------------------------------- Business ------------------------------- */

function BusinessSection({ me }: { me: Me }) {
  const refresh = useRefreshMe();
  const w = me.workspace;
  const [form, setForm] = useState({
    name: w.name,
    timeZone: w.timeZone,
    businessLegalName: w.businessLegalName ?? "",
    businessWebsite: w.businessWebsite ?? "",
    businessPhone: w.businessPhone ?? "",
    businessEmail: w.businessEmail ?? "",
    businessAddress: w.businessAddress ?? "",
    businessDescription: w.businessDescription ?? "",
  });
  const [status, setStatus] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const zones = useMemo(() => {
    const list = Intl.supportedValuesOf("timeZone");
    return list.includes(form.timeZone) ? list : [form.timeZone, ...list];
  }, [form.timeZone]);

  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setStatus(null);
    setBusy(true);
    try {
      await api.updateWorkspace(form);
      await refresh();
      setStatus({ tone: "success", text: "Business details saved." });
    } catch (err) {
      setStatus({ tone: "danger", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="max-w-2xl">
      <CardHeader title="Business details" description="Used across Quickle and, later, for your 10DLC texting registration." />
      <CardBody>
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          {status && <Alert tone={status.tone}>{status.text}</Alert>}
          <Field label="Workspace name">{(p) => <Input {...p} value={form.name} onChange={set("name")} />}</Field>
          <Field label="Time zone" hint="Used for schedules, reports and quiet hours.">
            {(p) => (
              <Select {...p} value={form.timeZone} onChange={set("timeZone")}>
                {zones.map((z) => (
                  <option key={z} value={z}>
                    {z.replace(/_/g, " ")}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Legal business name" hint="Exactly as registered with the IRS (needed for 10DLC).">
            {(p) => <Input {...p} value={form.businessLegalName} onChange={set("businessLegalName")} />}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Website">{(p) => <Input {...p} type="url" placeholder="https://" value={form.businessWebsite} onChange={set("businessWebsite")} />}</Field>
            <Field label="Business phone">{(p) => <Input {...p} type="tel" value={form.businessPhone} onChange={set("businessPhone")} />}</Field>
          </div>
          <Field label="Business email">{(p) => <Input {...p} type="email" value={form.businessEmail} onChange={set("businessEmail")} />}</Field>
          <Field label="Business address">{(p) => <Textarea {...p} rows={3} value={form.businessAddress} onChange={set("businessAddress")} />}</Field>
          <Field
            label="What your business does"
            hint="One or two sentences for your public website, for example: We help roofing companies in New Jersey get more jobs with Google ads and follow-up texts."
          >
            {(p) => <Textarea {...p} rows={3} maxLength={600} value={form.businessDescription} onChange={set("businessDescription")} />}
          </Field>
          <div>
            <Button type="submit" loading={busy}>
              Save business details
            </Button>
          </div>
        </form>
      </CardBody>
    </Card>
  );
}

/* ------------------------------- Activity ------------------------------- */

function ActivitySection({ me }: { me: Me }) {
  const q = useInfiniteQuery({
    queryKey: ["activity"],
    queryFn: ({ pageParam }) => api.activity(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.entries.length === 50 ? last.entries.at(-1)?.createdAt : undefined),
    staleTime: 0,
  });
  const fmt = useMemo(
    () => new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: me.workspace.timeZone }),
    [me.workspace.timeZone],
  );

  if (q.isPending) return <LoadingState label="Loading activity…" />;
  if (q.isError) return <ErrorState message={q.error.message} onRetry={() => q.refetch()} />;
  const entries = q.data.pages.flatMap((p) => p.entries);

  return (
    <Card>
      <CardHeader title="Activity log" description={`Sign-ins and account changes, shown in ${me.workspace.timeZone.replace(/_/g, " ")} time.`} />
      {entries.length === 0 ? (
        <EmptyState icon={<History size={20} />} title="No activity yet" />
      ) : (
        <Table>
          <THead>
            <tr>
              <Th>When</Th>
              <Th>What happened</Th>
              <Th>Who</Th>
              <Th className="hidden sm:table-cell">IP address</Th>
            </tr>
          </THead>
          <tbody>
            {entries.map((e) => (
              <Tr key={e.id}>
                <Td className="whitespace-nowrap text-muted">{fmt.format(new Date(e.createdAt))}</Td>
                <Td className={e.action.endsWith("_failed") ? "font-medium text-danger" : "font-medium"}>{ACTIVITY_LABELS[e.action] ?? e.action}</Td>
                <Td>{e.actorName}</Td>
                <Td className="hidden font-mono text-xs text-muted sm:table-cell">{e.ipAddress ?? "—"}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
      {q.hasNextPage && (
        <div className="border-t border-line px-5 py-3">
          <Button variant="secondary" size="sm" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
            Load more
          </Button>
        </div>
      )}
    </Card>
  );
}
