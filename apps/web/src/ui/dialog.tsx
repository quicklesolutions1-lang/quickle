import type { ReactNode } from "react";
import { Dialog as R } from "radix-ui";
import { X } from "lucide-react";

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  size = "md",
}: {
  size?: "md" | "lg" | "xl";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <R.Root open={open} onOpenChange={onOpenChange}>
      <R.Portal>
        <R.Overlay className="fixed inset-0 z-40 bg-ink/40" />
        <R.Content
          className={`q-in fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-line bg-paper shadow-pop focus:outline-none ${size === "xl" ? "max-w-4xl" : size === "lg" ? "max-w-2xl" : "max-w-md"}`}
        >
          <div className="flex items-start justify-between gap-4 px-5 pt-5">
            <div>
              <R.Title className="text-base font-semibold">{title}</R.Title>
              {description ? (
                <R.Description className="mt-1 text-sm text-muted">{description}</R.Description>
              ) : (
                <R.Description className="sr-only">{title}</R.Description>
              )}
            </div>
            <R.Close aria-label="Close" className="rounded-md p-1 text-muted hover:bg-hover hover:text-ink">
              <X size={16} />
            </R.Close>
          </div>
          {children && <div className="min-h-0 overflow-y-auto px-5 py-4">{children}</div>}
          {footer && <div className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
        </R.Content>
      </R.Portal>
    </R.Root>
  );
}
