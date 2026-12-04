export function Logo({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 font-semibold tracking-tight ${className}`}>
      <svg width="24" height="24" viewBox="0 0 32 32" aria-hidden>
        <rect width="32" height="32" rx="8" fill="currentColor" />
        <path
          d="M16 7a9 9 0 1 0 5.2 16.35L24 26l2-2-2.65-2.8A9 9 0 0 0 16 7Zm0 3.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11Z"
          className="fill-paper"
        />
      </svg>
      <span className="text-base">Quickle</span>
    </span>
  );
}
