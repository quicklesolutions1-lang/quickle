import { useMemo } from "react";
import { countSegments } from "@quickle/shared";
import { cn } from "../../lib/cn";

/** "38/160 · 1 segment": how many texts this message costs. */
export function SegmentCounter({ text }: { text: string }) {
  const s = useMemo(() => countSegments(text), [text]);
  if (!text) return null;
  return (
    <span className={cn("text-xs tabular-nums", s.segments > 1 ? "text-warning" : "text-muted")} title={s.encoding === "ucs2" ? `Special characters (${s.unicodeChars.slice(0, 5).join(" ")}) shorten each segment to ${s.perSegment} characters.` : undefined}>
      {s.units}/{s.segments * s.perSegment} · {s.segments} segment{s.segments === 1 ? "" : "s"}
      {s.encoding === "ucs2" && " · special characters"}
    </span>
  );
}

