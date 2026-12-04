import { useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import Papa from "papaparse";
import { CheckCircle2, Download, FileUp, Plus } from "lucide-react";
import { IMPORT_MAX_BYTES, IMPORT_MAX_ROWS, STANDARD_FIELDS, type ImportResult, type ImportTarget, type StandardField } from "@quickle/shared";
import { crm, qk } from "../../lib/crm-api";
import { cn } from "../../lib/cn";
import { Alert, Button, Card, CardHeader, Field, Input, PageHeader, Select, Table, Td, Th, THead, Tr, useToast } from "../../ui";
import { TagChips, TagPicker, useFields, useLists, useTags } from "./components";

interface Loaded {
  name: string;
  text: string;
  /** Every line of the file, blank lines included, so row numbers match. */
  table: string[][];
  header: string[];
  rowCount: number;
}

/** Common header spellings → field. */
const GUESSES: [RegExp, ImportTarget][] = [
  [/^(full ?name|name|contact( name)?)$/, "fullName"],
  [/^(first( ?name)?|given name|fname)$/, "firstName"],
  [/^(last( ?name)?|surname|family name|lname)$/, "lastName"],
  [/^(business|company|business name|company name|organi[sz]ation)$/, "businessName"],
  [/(phone|mobile|cell|telephone|tel)/, "phone"],
  [/(e-?mail)/, "email"],
  [/^(website|web ?site|url|site)$/, "website"],
  [/^(address|street|address ?1|street address)$/, "address"],
  [/^(city|town)$/, "city"],
  [/^(state|province|region)$/, "state"],
  [/^(zip|zip ?code|postal ?code|postcode)$/, "postalCode"],
  [/^(source|lead source)$/, "source"],
  [/^(tags?|labels?)$/, "tags"],
];

function guess(header: string, fields: { id: string; label: string }[], used: Set<string>): ImportTarget {
  const h = header.trim().toLowerCase().replace(/[_]+/g, " ");
  const custom = fields.find((f) => f.label.toLowerCase() === h);
  if (custom && !used.has(`custom:${custom.id}`)) return `custom:${custom.id}`;
  for (const [re, target] of GUESSES) if (re.test(h) && (target === "tags" || !used.has(target))) return target;
  return "skip";
}

function downloadCsv(name: string, rows: (string | number)[][]) {
  const blob = new Blob([Papa.unparse(rows)], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function ImportPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: fields = [] } = useFields();
  const { data: lists = [] } = useLists();
  const { data: tags = [] } = useTags();
  const fileInput = useRef<HTMLInputElement>(null);

  const [file, setFile] = useState<Loaded | null>(null);
  const [mapping, setMapping] = useState<ImportTarget[]>([]);
  const [onDuplicate, setOnDuplicate] = useState<"skip" | "update">("skip");
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [listId, setListId] = useState("");
  const [source, setSource] = useState("");
  const [check, setCheck] = useState<ImportResult | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState<"check" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  async function load(f: File) {
    setError(null);
    setCheck(null);
    setResult(null);
    if (f.size > IMPORT_MAX_BYTES) return setError("This file is larger than 20 MB. Split it into smaller files.");
    const text = (await f.text()).replace(/^﻿/, "");
    const parsed = Papa.parse<string[]>(text, { skipEmptyLines: false });
    const table = parsed.data;
    const header = table[0] ?? [];
    const rowCount = table.slice(1).filter((r) => r.some((c) => (c ?? "").trim())).length;
    if (!header.some((h) => h.trim()) || rowCount === 0) return setError("That file has no rows under the header. Check it's a CSV with a header row.");
    if (rowCount > IMPORT_MAX_ROWS) return setError(`That file has ${rowCount.toLocaleString()} rows. The limit is ${IMPORT_MAX_ROWS.toLocaleString()} per import; split the file.`);
    // Custom fields must be loaded before columns are matched to them.
    const defs = await qc.ensureQueryData({ queryKey: qk.fields, queryFn: crm.fields });
    const used = new Set<string>();
    setMapping(
      header.map((h) => {
        const t = guess(h, defs, used);
        if (t !== "skip" && t !== "tags") used.add(t);
        return t;
      }),
    );
    setFile({ name: f.name, text, table, header, rowCount });
  }

  const preview = useMemo(() => (file ? file.table.slice(1).filter((r) => r.some((c) => (c ?? "").trim())).slice(0, 3) : []), [file]);
  const duplicateTarget = useMemo(() => {
    const seen = new Set<string>();
    for (const t of mapping) {
      if (t === "skip" || t === "tags") continue;
      if (seen.has(t)) return true;
      seen.add(t);
    }
    return false;
  }, [mapping]);

  function reportRows(r: ImportResult) {
    if (!file) return [];
    const rows: (string | number)[][] = [["Row", "Column", "Problem", ...file.header]];
    for (const e of r.errors) rows.push([e.row, e.column ?? "", e.message, ...(file.table[e.row - 1] ?? [])]);
    for (const s of r.skippedRows) rows.push([s.row, "", s.reason, ...(file.table[s.row - 1] ?? [])]);
    return rows;
  }

  async function run(dryRun: boolean) {
    if (!file) return;
    setBusy(dryRun ? "check" : "import");
    setError(null);
    try {
      const r = await crm.importCsv({ csv: file.text, mapping, onDuplicate, tagIds, listId: listId || null, source: source.trim() || undefined, dryRun });
      if (dryRun) setCheck(r);
      else {
        setResult(r);
        await Promise.all([qc.invalidateQueries({ queryKey: qk.contacts }), qc.invalidateQueries({ queryKey: qk.tags }), qc.invalidateQueries({ queryKey: qk.lists })]);
        toast.success(`Imported: ${r.created.toLocaleString()} new, ${r.updated.toLocaleString()} updated.`);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  function reset() {
    setFile(null);
    setCheck(null);
    setResult(null);
    setError(null);
    setTagIds([]);
    setListId("");
    setSource("");
    if (fileInput.current) fileInput.current.value = "";
  }

  const targetOptions = (
    <>
      <option value="skip">Don't import</option>
      <option value="fullName">Full name (split into first and last)</option>
      {(Object.keys(STANDARD_FIELDS) as StandardField[]).map((k) => (
        <option key={k} value={k}>
          {STANDARD_FIELDS[k]}
        </option>
      ))}
      <option value="tags">Tags (comma-separated)</option>
      {fields.length > 0 && (
        <optgroup label="Custom fields">
          {fields.map((f) => (
            <option key={f.id} value={`custom:${f.id}`}>
              {f.label}
            </option>
          ))}
        </optgroup>
      )}
    </>
  );

  if (result && file) {
    const problems = result.errors.length + result.skippedRows.length;
    return (
      <>
        <PageHeader title="Import finished" />
        <Card>
          <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
            <CheckCircle2 size={36} className="text-success" />
            <p className="text-base font-semibold">{file.rowCount.toLocaleString()} rows processed</p>
            <Summary r={result} />
            <div className="mt-2 flex flex-wrap justify-center gap-2">
              {problems > 0 && (
                <Button variant="secondary" onClick={() => downloadCsv(`import-report-${file.name}`, reportRows(result))}>
                  <Download size={15} /> Download report of {problems.toLocaleString()} row{problems === 1 ? "" : "s"} not imported
                </Button>
              )}
              <Link to="/contacts" className="inline-flex h-9 items-center rounded-md bg-ink px-4 text-sm font-medium text-paper hover:bg-ink-soft">
                View contacts
              </Link>
              <Button variant="ghost" onClick={reset}>
                Import another file
              </Button>
            </div>
          </div>
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader title="Import contacts" description="Upload a CSV file (up to 50,000 rows). You'll check it before anything is saved." />
      {error && (
        <div className="mb-4">
          <Alert tone="danger">{error}</Alert>
        </div>
      )}
      {!file ? (
        <Card>
          <label
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              const f = e.dataTransfer.files[0];
              if (f) void load(f);
            }}
            className={cn("m-4 flex cursor-pointer flex-col items-center gap-3 rounded-lg border-2 border-dashed px-6 py-14 text-center", dragOver ? "border-ink bg-hover" : "border-line-strong")}
          >
            <FileUp size={28} className="text-muted" />
            <span className="text-sm font-medium">Drop a CSV file here, or click to choose one</span>
            <span className="text-xs text-muted">Export from Google Sheets or Excel with “Download as CSV”. The first row should be column names.</span>
            <input ref={fileInput} type="file" accept=".csv,text/csv" className="sr-only" aria-label="CSV file" onChange={(e) => e.target.files?.[0] && void load(e.target.files[0])} />
          </label>
        </Card>
      ) : (
        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader
              title="1. Match your columns"
              description={`${file.name} · ${file.rowCount.toLocaleString()} rows. Choose which field each column goes into.`}
              action={
                <Button size="sm" variant="ghost" onClick={reset}>
                  Choose another file
                </Button>
              }
            />
            <Table>
              <THead>
                <tr>
                  <Th>Column in your file</Th>
                <Th>Example values</Th>
                <Th>Import into</Th>
                </tr>
              </THead>
              <tbody>
                {file.header.map((h, i) => (
                  <Tr key={i}>
                    <Td className="font-medium">{h || <span className="text-muted">(no name)</span>}</Td>
                    <Td className="max-w-64 truncate text-muted">{preview.map((r) => r[i]).filter(Boolean).join(" · ") || "—"}</Td>
                    <Td>
                      <Select
                        aria-label={`Import ${h || `column ${i + 1}`} into`}
                        className="min-w-48"
                        value={mapping[i] ?? "skip"}
                        onChange={(e) => {
                          setCheck(null);
                          setMapping((m) => m.map((t, j) => (j === i ? (e.target.value as ImportTarget) : t)));
                        }}
                      >
                        {targetOptions}
                      </Select>
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
            {duplicateTarget && (
              <div className="px-5 pb-4">
                <Alert tone="warning">Two columns go into the same field. Each field can be used once.</Alert>
              </div>
            )}
          </Card>

          <Card>
            <CardHeader title="2. Options" />
            <div className="grid gap-4 border-t border-line px-5 py-4 sm:grid-cols-2">
              <Field label="If a contact already exists (same phone, or same email when there's no phone)">
                {(p) => (
                  <Select
                    {...p}
                    value={onDuplicate}
                    onChange={(e) => {
                      setCheck(null);
                      setOnDuplicate(e.target.value as "skip" | "update");
                    }}
                  >
                    <option value="skip">Skip the row (keep what's saved)</option>
                    <option value="update">Update the contact with the file's values</option>
                  </Select>
                )}
              </Field>
              <Field label="Add everyone to a list (optional)">
                {(p) => (
                  <Select {...p} value={listId} onChange={(e) => setListId(e.target.value)}>
                    <option value="">No list</option>
                    {lists
                      .filter((l) => l.kind === "static")
                      .map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.name}
                        </option>
                      ))}
                  </Select>
                )}
              </Field>
              <Field label="Source (optional)" hint="Saved on new contacts, e.g. “Chamber of Commerce list”.">
                {(p) => <Input {...p} value={source} onChange={(e) => setSource(e.target.value)} placeholder={`CSV import: ${file.name}`} />}
              </Field>
              <div className="flex flex-col gap-1.5">
                <span className="text-sm font-medium">Tag everyone (optional)</span>
                <div className="flex flex-wrap items-center gap-2">
                  <TagChips tags={tags.filter((t) => tagIds.includes(t.id))} onRemove={(id) => setTagIds((ids) => ids.filter((x) => x !== id))} />
                  <TagPicker
                    value={tagIds}
                    onChange={setTagIds}
                    trigger={
                      <Button size="sm" variant="secondary">
                        <Plus size={13} /> Add tags
                      </Button>
                    }
                  />
                </div>
              </div>
            </div>
            <div className="border-t border-line px-5 py-3 text-xs text-muted">
              Imported contacts have no texting consent unless you record it. They're stored and organized, but campaigns will skip them until they opt in or text you first.
            </div>
          </Card>

          <Card>
            <CardHeader title="3. Check and import" description="Checking reads every row and reports problems. Nothing is saved until you import." />
            <div className="flex flex-col gap-4 border-t border-line px-5 py-4">
              {check && (
                <>
                  <Summary r={check} preview />
                  {check.errors.length > 0 && (
                    <div className="overflow-hidden rounded-md border border-line">
                      <Table>
                        <THead>
                          <tr>
                            <Th>Row</Th>
                          <Th>Column</Th>
                          <Th>Problem</Th>
                          </tr>
                        </THead>
                        <tbody>
                          {check.errors.slice(0, 20).map((e, i) => (
                            <Tr key={i}>
                              <Td className="tabular-nums">{e.row}</Td>
                              <Td>{e.column ?? "—"}</Td>
                              <Td>{e.message}</Td>
                            </Tr>
                          ))}
                        </tbody>
                      </Table>
                      {check.errors.length > 20 && <p className="border-t border-line px-4 py-2 text-xs text-muted">And {(check.errors.length - 20).toLocaleString()} more in the report.</p>}
                    </div>
                  )}
                  {check.errors.length + check.skippedRows.length > 0 && (
                    <Button variant="secondary" className="self-start" onClick={() => downloadCsv(`import-check-${file.name}`, reportRows(check))}>
                      <Download size={15} /> Download the problem rows
                    </Button>
                  )}
                </>
              )}
              <div className="flex flex-wrap gap-2">
                <Button variant={check ? "secondary" : "primary"} loading={busy === "check"} disabled={!!busy || duplicateTarget} onClick={() => run(true)}>
                  {check ? "Check again" : "Check file"}
                </Button>
                {check && (
                  <Button loading={busy === "import"} disabled={!!busy || duplicateTarget || check.created + check.updated === 0} onClick={() => run(false)}>
                    Import {(check.created + check.updated).toLocaleString()} contact{check.created + check.updated === 1 ? "" : "s"}
                  </Button>
                )}
              </div>
            </div>
          </Card>
        </div>
      )}
    </>
  );
}

function Summary({ r, preview }: { r: ImportResult; preview?: boolean }) {
  const items = [
    { label: preview ? "Will be added" : "Added", value: r.created },
    { label: preview ? "Will be updated" : "Updated", value: r.updated },
    { label: "Skipped (already exist)", value: r.skipped },
    { label: "Rows with problems", value: r.failed, danger: r.failed > 0 },
  ];
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {items.map((i) => (
        <div key={i.label} className="rounded-md border border-line px-4 py-3">
          <dt className="text-xs text-muted">{i.label}</dt>
          <dd className={cn("text-xl font-semibold tabular-nums", i.danger && "text-danger")}>{i.value.toLocaleString()}</dd>
        </div>
      ))}
    </dl>
  );
}
