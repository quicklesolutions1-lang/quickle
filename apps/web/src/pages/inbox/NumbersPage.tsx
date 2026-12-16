import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CheckCircle2, CircleDashed, MoreHorizontal, Phone, Plus, RefreshCw } from "lucide-react";
import { formatPhone } from "@quickle/shared";
import { inboxApi } from "../../lib/inbox-api";
import { Alert, Badge, Button, Card, CardHeader, Dialog, EmptyState, ErrorState, Field, Input, LoadingState, Menu, PageHeader, Textarea, useToast } from "../../ui";

export function NumbersPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const numbers = useQuery({ queryKey: ["numbers"], queryFn: inboxApi.numbers });
  const status = useQuery({ queryKey: ["messaging", "status"], queryFn: inboxApi.status });
  const [adding, setAdding] = useState(false);
  const [syncing, setSyncing] = useState(false);

  async function refresh() {
    await Promise.all([qc.invalidateQueries({ queryKey: ["numbers"] }), qc.invalidateQueries({ queryKey: ["messaging"] })]);
  }
  async function run(fn: () => Promise<unknown>, msg: string) {
    try {
      await fn();
      await refresh();
      toast.success(msg);
    } catch (err) {
      toast.error(err);
    }
  }

  const s = status.data;
  return (
    <>
      <PageHeader
        title="Numbers"
        description="The Telnyx phone numbers you text from. Buying numbers and 10DLC registration come in a later stage."
        actions={
          <>
            {s?.provider === "telnyx" && s.apiKeySet && (
              <Button
                variant="secondary"
                loading={syncing}
                onClick={async () => {
                  setSyncing(true);
                  await run(async () => {
                    const r = await inboxApi.syncNumbers();
                    if (!r.added) throw new Error(r.found ? "All your Telnyx numbers are already here." : "No numbers found in your Telnyx account.");
                  }, "Numbers added from Telnyx.");
                  setSyncing(false);
                }}
              >
                <RefreshCw size={15} /> Get from Telnyx
              </Button>
            )}
            <Button onClick={() => setAdding(true)}>
              <Plus size={15} /> Add number
            </Button>
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader title="Your numbers" description="New conversations use the default number. Replies always come from the number the contact texted." />
            {numbers.isPending ? (
              <LoadingState />
            ) : numbers.isError ? (
              <ErrorState message={numbers.error.message} onRetry={() => numbers.refetch()} />
            ) : !numbers.data.length ? (
              <EmptyState icon={<Phone size={20} />} title="No numbers yet" description="Add the number you bought in Telnyx to start texting." />
            ) : (
              <ul className="divide-y divide-line border-t border-line">
                {numbers.data.map((n) => (
                  <li key={n.id} className="flex items-center gap-3 px-5 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                        {formatPhone(n.number)}
                        {n.isDefault && <Badge tone="solid">Default</Badge>}
                        {n.status === "inactive" && <Badge>Off</Badge>}
                      </p>
                      <p className="text-xs text-muted">
                        {n.label ? `${n.label} · ` : ""}
                        {n.conversationCount.toLocaleString()} conversation{n.conversationCount === 1 ? "" : "s"}
                      </p>
                    </div>
                    <Menu
                      trigger={
                        <button type="button" aria-label={`Options for ${formatPhone(n.number)}`} className="rounded p-1 text-muted hover:bg-hover hover:text-ink">
                          <MoreHorizontal size={16} />
                        </button>
                      }
                      items={[
                        { label: "Make default", disabled: n.isDefault, onSelect: () => run(() => inboxApi.updateNumber(n.id, { isDefault: true }), "Default number changed.") },
                        n.status === "active"
                          ? { label: "Turn off", onSelect: () => run(() => inboxApi.updateNumber(n.id, { status: "inactive" }), "Number turned off.") }
                          : { label: "Turn on", onSelect: () => run(() => inboxApi.updateNumber(n.id, { status: "active" }), "Number turned on.") },
                        "separator",
                        { label: "Remove", danger: true, onSelect: () => run(() => inboxApi.deleteNumber(n.id), "Number removed.") },
                      ]}
                    />
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <KeywordRepliesCard />
        </div>

        <Card>
          <CardHeader title="Telnyx connection" />
          <div className="flex flex-col gap-3 border-t border-line px-5 py-4 text-sm">
            {!s ? (
              <LoadingState />
            ) : s.provider === "fake" ? (
              <>
                <Alert tone="info" title="Test mode">
                  Nothing is really sent. Texts show as delivered straight away. On your live server Quickle uses Telnyx.
                </Alert>
                <SimulateInbound />
              </>
            ) : (
              <>
                <StatusRow ok={s.apiKeySet} label="API key" detail={s.apiKeySet ? "Set on the server" : "Missing: add TELNYX_API_KEY on the server"} />
                <StatusRow ok={s.webhookKeySet} label="Webhook signing key" detail={s.webhookKeySet ? "Set: incoming texts are checked" : "Missing: add TELNYX_PUBLIC_KEY on the server"} />
                <StatusRow ok={s.numbers > 0} label="Numbers" detail={`${s.numbers} added`} />
                <div>
                  <p className="font-medium">Webhook URL</p>
                  <p className="text-xs text-muted">Paste this into your Telnyx messaging profile under “Send a webhook to this URL”.</p>
                  <code className="mt-1 block rounded border border-line bg-canvas px-2 py-1.5 text-xs break-all select-all">{s.webhookUrl}</code>
                </div>
              </>
            )}
          </div>
        </Card>
      </div>

      <AddNumberDialog open={adding} onOpenChange={setAdding} onAdded={refresh} />
    </>
  );
}

function StatusRow({ ok, label, detail }: { ok: boolean; label: string; detail: string }) {
  return (
    <div className="flex items-start gap-2">
      {ok ? <CheckCircle2 size={16} className="mt-0.5 text-success" /> : <CircleDashed size={16} className="mt-0.5 text-warning" />}
      <div>
        <p className="font-medium">{label}</p>
        <p className="text-xs text-muted">{detail}</p>
      </div>
    </div>
  );
}

function AddNumberDialog({ open, onOpenChange, onAdded }: { open: boolean; onOpenChange: (o: boolean) => void; onAdded: () => Promise<unknown> }) {
  const toast = useToast();
  const [number, setNumber] = useState("");
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setNumber("");
      setLabel("");
      setError(null);
    }
  }, [open]);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add a number"
      description="Use a number you already own in Telnyx, assigned to your messaging profile."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="number-form" loading={busy}>
            Add number
          </Button>
        </>
      }
    >
      <form
        id="number-form"
        className="flex flex-col gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await inboxApi.addNumber(number, label);
            await onAdded();
            toast.success("Number added.");
            onOpenChange(false);
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Phone number">{(p) => <Input {...p} autoFocus type="tel" value={number} onChange={(e) => setNumber(e.target.value)} placeholder="(555) 555-0100" />}</Field>
        <Field label="Label (optional)">{(p) => <Input {...p} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Main line" />}</Field>
      </form>
    </Dialog>
  );
}

function KeywordRepliesCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ["messaging", "keywords"], queryFn: inboxApi.keywordReplies });
  const [form, setForm] = useState({ help: "", stop: "", start: "" });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (q.data) setForm({ help: q.data.help ?? "", stop: q.data.stop ?? "", start: q.data.start ?? "" });
  }, [q.data]);
  if (!q.data) return null;
  const rows = [
    ["help", "HELP or INFO"],
    ["stop", "STOP, UNSUBSCRIBE, CANCEL…"],
    ["start", "START or UNSTOP"],
  ] as const;
  return (
    <Card>
      <CardHeader title="Automatic replies" description="Carriers require an answer to these words. STOP also opts the person out for good until they text START. Leave a box empty to use the default." />
      <form
        className="flex flex-col gap-4 border-t border-line px-5 py-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await inboxApi.saveKeywordReplies({ help: form.help.trim() || null, stop: form.stop.trim() || null, start: form.start.trim() || null });
            await qc.invalidateQueries({ queryKey: ["messaging", "keywords"] });
            toast.success("Automatic replies saved.");
          } catch (err) {
            toast.error(err);
          } finally {
            setBusy(false);
          }
        }}
      >
        {!q.data.supportContact && !form.help.trim() && (
          <Alert tone="warning" title="Add how people can reach you">
            Carriers require the HELP reply to include a support email or phone. Add one under{" "}
            <Link to="/account" search={{ tab: "business" }} className="underline">
              Account, Business
            </Link>{" "}
            and Quickle puts it in the reply for you.
          </Alert>
        )}
        {rows.map(([k, label]) => (
          <Field key={k} label={`When someone texts ${label}`}>
            {(p) => <Textarea {...p} rows={2} value={form[k]} placeholder={q.data.defaults[k]} onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value }))} />}
          </Field>
        ))}
        <Button type="submit" className="self-start" loading={busy}>
          Save replies
        </Button>
      </form>
    </Card>
  );
}

function SimulateInbound() {
  const qc = useQueryClient();
  const toast = useToast();
  const [from, setFrom] = useState("");
  const [text, setText] = useState("");
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await inboxApi.simulateInbound(from, text);
          await qc.invalidateQueries({ queryKey: ["inbox"] });
          toast.success("Incoming text simulated. Check the Inbox.");
          setText("");
        } catch (err) {
          toast.error(err);
        }
      }}
    >
      <p className="font-medium">Pretend someone texted you</p>
      <Input aria-label="From number" placeholder="From, e.g. (202) 555-0123" value={from} onChange={(e) => setFrom(e.target.value)} />
      <Input aria-label="Text" placeholder="Their message (try STOP or HELP)" value={text} onChange={(e) => setText(e.target.value)} />
      <Button type="submit" size="sm" variant="secondary" className="self-start" disabled={!from || !text}>
        Simulate incoming text
      </Button>
    </form>
  );
}
