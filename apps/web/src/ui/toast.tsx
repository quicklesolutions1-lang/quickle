import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { CheckCircle2, X, XCircle } from "lucide-react";

interface Toast {
  id: number;
  tone: "success" | "danger";
  text: string;
}

const ToastContext = createContext<(tone: Toast["tone"], text: string) => void>(() => undefined);

/** Short confirmations ("12 contacts tagged") that fade away on their own. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const show = useCallback((tone: Toast["tone"], text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, tone, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === "danger" ? 7000 : 4000);
  }, []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 z-[60] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2">
        {toasts.map((t) => (
          <div key={t.id} role="status" className="q-in pointer-events-auto flex items-start gap-2.5 rounded-md border border-line bg-paper px-3.5 py-3 text-sm shadow-pop">
            {t.tone === "success" ? <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-success" /> : <XCircle size={16} className="mt-0.5 shrink-0 text-danger" />}
            <span className="flex-1">{t.text}</span>
            <button type="button" aria-label="Dismiss" className="text-muted hover:text-ink" onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}>
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const show = useContext(ToastContext);
  return {
    success: (text: string) => show("success", text),
    error: (err: unknown) => show("danger", err instanceof Error ? err.message : String(err)),
  };
}
