import type { ReactNode } from "react";
import { Logo } from "./Logo";

export function AuthLayout({ title, description, children, wide }: { title: string; description?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-canvas px-4 py-10">
      <Logo className="mb-8" />
      <div className={`w-full ${wide ? "max-w-lg" : "max-w-sm"} rounded-lg border border-line bg-paper p-6 shadow-card sm:p-8`}>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1.5 text-sm text-muted">{description}</p>}
        <div className="mt-6">{children}</div>
      </div>
    </div>
  );
}
