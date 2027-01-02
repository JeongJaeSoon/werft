import type { JSX } from "react";

import { cn } from "../foundations/cn.ts";

/** Lines added and removed, green then red: "+8 −3". */
export function DiffStat({
  additions,
  deletions,
  className,
}: {
  readonly additions: number;
  readonly deletions: number;
  readonly className?: string | undefined;
}): JSX.Element {
  return (
    <span
      data-slot="diff-stat"
      className={cn(
        "inline-flex gap-2 font-medium text-caption tabular-nums",
        className,
      )}
    >
      <span className="text-[var(--werft-tone-success-fg)]">+{additions}</span>
      <span className="text-[var(--werft-tone-danger-fg)]">−{deletions}</span>
    </span>
  );
}
