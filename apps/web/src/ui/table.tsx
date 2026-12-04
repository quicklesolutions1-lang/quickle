import type { ReactNode } from "react";
import { cn } from "../lib/cn";

export function Table({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className="overflow-x-auto">
      <table className={cn("w-full border-collapse text-left text-sm", className)}>{children}</table>
    </div>
  );
}
export function THead({ children }: { children: ReactNode }) {
  return <thead className="border-b border-line bg-canvas text-xs uppercase tracking-wide text-muted">{children}</thead>;
}
export function Th({ children, className }: { children?: ReactNode; className?: string }) {
  return <th className={cn("px-5 py-2.5 font-medium", className)}>{children}</th>;
}
export function Tr({ children }: { children: ReactNode }) {
  return <tr className="border-b border-line last:border-0 hover:bg-hover/60">{children}</tr>;
}
export function Td({ children, className }: { children?: ReactNode; className?: string }) {
  return <td className={cn("px-5 py-3 align-top", className)}>{children}</td>;
}
