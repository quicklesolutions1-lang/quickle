import { useState } from "react";
import { Check, Copy, Download, Printer } from "lucide-react";
import { Alert, Button } from "../ui";

/** Shows freshly made recovery codes once, with copy, download and print. */
export function RecoveryCodesPanel({ codes, email }: { codes: string[]; email: string }) {
  const [copied, setCopied] = useState(false);
  const text = `Quickle recovery codes for ${email}\nCreated ${new Date().toLocaleString()}\n\nEach code works once. Use one on the "Forgot password" page.\n\n${codes.join("\n")}\n`;

  async function copy() {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "quickle-recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex flex-col gap-4">
      <Alert tone="warning" title="Save these now. You won't see them again.">
        If you forget your password or lose your phone, one of these codes lets you back in. Keep them in a password manager or print them.
      </Alert>
      <ol data-testid="recovery-codes" className="grid grid-cols-2 gap-x-6 gap-y-2 rounded-md border border-line bg-canvas px-5 py-4 font-mono text-sm">
        {codes.map((c) => (
          <li key={c} className="tracking-wider">
            {c}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" onClick={copy}>
          {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy"}
        </Button>
        <Button variant="secondary" size="sm" onClick={download}>
          <Download size={14} /> Download
        </Button>
        <Button variant="secondary" size="sm" onClick={() => window.print()}>
          <Printer size={14} /> Print
        </Button>
      </div>
    </div>
  );
}
