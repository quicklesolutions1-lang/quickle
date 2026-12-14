import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { Plus, Send, Users } from "lucide-react";
import {
  formatPhone,
  MERGE_FIELDS,
  SKIP_REASON_LABELS,
  unknownMergeFields,
  type CampaignAudience,
  type MergeField,
} from "@quickle/shared";
import { campaignsApi } from "../../lib/campaigns-api";
import { inboxApi } from "../../lib/inbox-api";
import { Alert, Button, Card, CardBody, CardHeader, Dialog, ErrorState, Field, Input, LoadingState, PageHeader, Select, Textarea, useToast } from "../../ui";
import { TagChips, TagPicker, useLists, usePipelines, useTags } from "../contacts/components";
import { SegmentCounter } from "../inbox/SegmentCounter";
import { TemplatePicker } from "../inbox/InboxPage";

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const hasAudience = (a: CampaignAudience) => !!(a.listId || a.tagIds?.length || a.stageId || a.pipelineId);

/** New campaign, or editing a draft or scheduled one. */
export function CampaignEditorPage() {
  const params = useParams({ strict: false }) as { campaignId?: string };
  const existing = useQuery({ queryKey: ["campaigns", params.campaignId], queryFn: () => campaignsApi.get(params.campaignId!), enabled: !!params.campaignId });
  if (params.campaignId && existing.isPending) return <LoadingState />;
  if (existing.isError) return <ErrorState message={existing.error.message} onRetry={() => existing.refetch()} />;
  return <Editor key={existing.data?.id ?? "new"} initial={existing.data} />;
}

function Editor({ initial }: { initial?: { id: string; name: string; body: string; audience: CampaignAudience; phoneNumberId: string | null } }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(initial?.name ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  const [listId, setListId] = useState(initial?.audience.listId ?? "");
  const [tagIds, setTagIds] = useState<string[]>(initial?.audience.tagIds ?? []);
  const [pipelineId, setPipelineId] = useState(initial?.audience.pipelineId ?? "");
  const [stageId, setStageId] = useState(initial?.audience.stageId ?? "");
  const [phoneNumberId, setPhoneNumberId] = useState(initial?.phoneNumberId ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(initial?.id ?? null);
  const [reviewing, setReviewing] = useState(false);

  const lists = useLists();
  const tags = useTags();
  const pipelines = usePipelines();
  const numbers = useQuery({ queryKey: ["numbers"], queryFn: inboxApi.numbers });
  const stages = pipelines.data?.find((p) => p.id === pipelineId)?.stages ?? [];

  const audience = useMemo<CampaignAudience>(
    () => ({
      ...(listId ? { listId } : {}),
      ...(tagIds.length ? { tagIds } : {}),
      ...(pipelineId ? { pipelineId } : {}),
      ...(stageId ? { stageId } : {}),
    }),
    [listId, tagIds, pipelineId, stageId],
  );
  const debounced = useDebounced(audience, 250);
  const preview = useQuery({ queryKey: ["campaigns", "preview", debounced], queryFn: () => campaignsApi.preview(debounced), enabled: hasAudience(debounced) });

  const area = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<number | null>(null);
  function insert(text: string, replaceAll = false) {
    const el = area.current;
    if (replaceAll || !el) {
      caret.current = text.length;
      return setBody(text);
    }
    const start = el.selectionStart;
    caret.current = start + text.length;
    setBody(body.slice(0, start) + text + body.slice(el.selectionEnd));
  }
  useLayoutEffect(() => {
    const el = area.current;
    if (el && caret.current !== null) {
      el.focus();
      el.setSelectionRange(caret.current, caret.current);
      caret.current = null;
    }
  }, [body]);
  const unknown = unknownMergeFields(body);

  async function save() {
    setError(null);
    if (!hasAudience(audience)) {
      setError("Choose a list, a tag or a pipeline stage.");
      return null;
    }
    setBusy(true);
    try {
      const input = { name, body, audience, phoneNumberId: phoneNumberId || null };
      let id = savedId;
      if (id) await campaignsApi.update(id, input);
      else id = (await campaignsApi.create(input)).id;
      setSavedId(id);
      await qc.invalidateQueries({ queryKey: ["campaigns"] });
      return id;
    } catch (err) {
      setError((err as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title={initial ? "Edit campaign" : "New campaign"} description="Write it once. Quickle fills in each person's name and sends at a steady pace inside your send schedule." />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <form
          className="flex flex-col gap-6"
          onSubmit={async (e) => {
            e.preventDefault();
            const id = await save();
            if (id) setReviewing(true);
          }}
        >
          {error && <Alert tone="danger">{error}</Alert>}
          <Card>
            <CardHeader title="1. Name" />
            <CardBody>
              <Field label="Campaign name" hint="Only you see this.">
                {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} placeholder="January roof check offer" />}
              </Field>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="2. Who gets it" description="Pick a list, tags and/or a pipeline stage. Contacts must match everything you pick." />
            <CardBody className="grid gap-4 sm:grid-cols-2">
              <Field label="List">
                {(p) => (
                  <Select {...p} value={listId} onChange={(e) => setListId(e.target.value)}>
                    <option value="">Any list</option>
                    {lists.data?.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name} ({l.contactCount.toLocaleString()})
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <div className="flex flex-col gap-1.5">
                <span className="text-sm font-medium text-ink">Tags</span>
                <div className="flex min-h-9 flex-wrap items-center gap-1.5">
                  <TagChips tags={(tags.data ?? []).filter((t) => tagIds.includes(t.id))} onRemove={(id) => setTagIds(tagIds.filter((x) => x !== id))} />
                  <TagPicker
                    allowCreate={false}
                    value={tagIds}
                    onChange={setTagIds}
                    trigger={
                      <Button variant="secondary" size="sm">
                        <Plus size={13} /> Choose tags
                      </Button>
                    }
                  />
                </div>
              </div>
              <Field label="Pipeline">
                {(p) => (
                  <Select
                    {...p}
                    value={pipelineId}
                    onChange={(e) => {
                      setPipelineId(e.target.value);
                      setStageId("");
                    }}
                  >
                    <option value="">Any pipeline</option>
                    {pipelines.data?.map((pl) => (
                      <option key={pl.id} value={pl.id}>
                        {pl.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Stage">
                {(p) => (
                  <Select {...p} value={stageId} disabled={!pipelineId} onChange={(e) => setStageId(e.target.value)}>
                    <option value="">{pipelineId ? "Any stage" : "Pick a pipeline first"}</option>
                    {stages.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="3. Message" description="Don't add opt-out wording: Quickle handles STOP and HELP replies automatically." />
            <CardBody className="flex flex-col gap-3">
              <Field label="Message">{(p) => <Textarea {...p} ref={area} rows={6} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Hi {{first_name}}, ..." />}</Field>
              <div className="-mt-1 flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-muted">Insert:</span>
                {(Object.keys(MERGE_FIELDS) as MergeField[]).map((f) => (
                  <button key={f} type="button" className="rounded border border-line px-1.5 py-0.5 text-xs hover:bg-hover" onClick={() => insert(`{{${f}}}`)}>
                    {MERGE_FIELDS[f]}
                  </button>
                ))}
                <TemplatePicker onPick={(b) => insert(b, true)} />
                <span className="flex-1" />
                <SegmentCounter text={body} />
              </div>
              {unknown.length > 0 && <Alert tone="warning">Quickle doesn't know {unknown.map((u) => `{{${u}}}`).join(", ")}. Use the Insert buttons.</Alert>}
              <Field label="Send from" hint="Replies come back to this number in your Inbox.">
                {(p) => (
                  <Select {...p} value={phoneNumberId} onChange={(e) => setPhoneNumberId(e.target.value)}>
                    <option value="">Default number</option>
                    {numbers.data?.map((n) => (
                      <option key={n.id} value={n.id}>
                        {formatPhone(n.number)}
                        {n.label ? ` · ${n.label}` : ""}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </CardBody>
          </Card>

          <div className="flex justify-end gap-2">
            <Button
              variant="secondary"
              loading={busy && !reviewing}
              onClick={async () => {
                const id = await save();
                if (id) {
                  toast.success("Draft saved.");
                  await navigate({ to: "/automations/campaigns/$campaignId", params: { campaignId: id } });
                }
              }}
            >
              Save draft
            </Button>
            <Button type="submit" loading={busy}>
              <Send size={15} /> Review and send
            </Button>
          </div>
        </form>

        <div className="lg:sticky lg:top-6 lg:self-start">
          <AudienceCard preview={hasAudience(debounced) ? preview.data : undefined} loading={hasAudience(debounced) && preview.isFetching} />
        </div>
      </div>

      {savedId && (
        <ReviewDialog
          open={reviewing}
          onOpenChange={setReviewing}
          campaignId={savedId}
          eligible={preview.data?.eligible ?? 0}
          onDone={() => navigate({ to: "/automations/campaigns/$campaignId", params: { campaignId: savedId } })}
        />
      )}
    </>
  );
}

function AudienceCard({ preview, loading }: { preview?: { total: number; eligible: number; skipped: Record<"no_phone" | "opted_out" | "no_consent", number> }; loading: boolean }) {
  const skipped = preview ? preview.total - preview.eligible : 0;
  return (
    <Card>
      <CardHeader title="Audience" />
      <CardBody className="flex flex-col gap-4" >
        {!preview ? (
          <p className="text-sm text-muted">{loading ? "Counting…" : "Pick who gets it to see how many people it reaches."}</p>
        ) : (
          <>
            <div aria-live="polite">
              <p className="flex items-center gap-2 text-3xl font-semibold tabular-nums" data-testid="eligible-count">
                <Users size={22} className="text-muted" /> {preview.eligible.toLocaleString()}
              </p>
              <p className="text-sm text-muted">
                {preview.eligible === 1 ? "person" : "people"} will get this text, out of {preview.total.toLocaleString()} matching.
              </p>
            </div>
            {skipped > 0 && (
              <div>
                <p className="mb-1.5 text-sm font-medium">{skipped.toLocaleString()} will be skipped</p>
                <ul className="flex flex-col gap-1 text-sm">
                  {(Object.keys(preview.skipped) as (keyof typeof preview.skipped)[])
                    .filter((k) => preview.skipped[k] > 0)
                    .map((k) => (
                      <li key={k} className="flex justify-between gap-3">
                        <span className="text-muted">{SKIP_REASON_LABELS[k]}</span>
                        <span className="tabular-nums">{preview.skipped[k].toLocaleString()}</span>
                      </li>
                    ))}
                </ul>
              </div>
            )}
            {preview.skipped.no_consent > 0 && (
              <p className="text-xs text-muted">
                Contacts with no consent stay in your CRM. They become reachable once they opt in or text you first, which protects your number from carrier blocking.
              </p>
            )}
          </>
        )}
      </CardBody>
    </Card>
  );
}

function ReviewDialog({ open, onOpenChange, campaignId, eligible, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; campaignId: string; eligible: number; onDone: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [mode, setMode] = useState<"now" | "later">("now");
  const [at, setAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const schedule = useQuery({ queryKey: ["send-schedule"], queryFn: campaignsApi.schedule, enabled: open });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Ready to send?"
      description={`${eligible.toLocaleString()} ${eligible === 1 ? "person" : "people"} will get this text. Consent is checked again for each person just before their text goes out.`}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Back
          </Button>
          <Button
            loading={busy}
            onClick={async () => {
              setError(null);
              if (mode === "later" && !at) return setError("Pick a date and time.");
              setBusy(true);
              try {
                await campaignsApi.launch(campaignId, mode === "later" ? new Date(at).toISOString() : null);
                await qc.invalidateQueries({ queryKey: ["campaigns"] });
                toast.success(mode === "now" ? "Campaign started." : "Campaign scheduled.");
                onDone();
              } catch (err) {
                setError((err as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {mode === "now" ? "Start sending" : "Schedule"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <fieldset className="flex flex-col gap-2">
          <legend className="sr-only">When</legend>
          <label className="flex items-start gap-2 text-sm">
            <input type="radio" name="when" className="mt-0.5" checked={mode === "now"} onChange={() => setMode("now")} />
            <span>
              <span className="font-medium">Start now</span>
              <span className="block text-muted">
                {schedule.data && !schedule.data.openNow && schedule.data.nextOpenAt
                  ? `Your send schedule is closed right now, so texts start ${new Date(schedule.data.nextOpenAt).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}.`
                  : "Texts go out at a steady pace within your send schedule."}
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="radio" name="when" className="mt-0.5" checked={mode === "later"} onChange={() => setMode("later")} />
            <span className="font-medium">Schedule for later</span>
          </label>
        </fieldset>
        {mode === "later" && (
          <Field label="Start at" hint="Sending still follows your weekly send schedule.">
            {(p) => <Input {...p} type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />}
          </Field>
        )}
      </div>
    </Dialog>
  );
}
