import { Meter, type MeterProps, Skeleton } from "@werft-ai/ui";
import type { JSX } from "react";

// No className or style: a caller could otherwise change the one thickness.
export type UsageMeterProps = Omit<
  MeterProps,
  "size" | "value" | "className" | "style"
> & {
  /** Undefined while it is read: a placeholder of the same height. */
  readonly value: number | undefined;
};

/**
 * Every share bar of the usage screen, a nested row's too: one thickness,
 * round ends and the chart track, so no card draws its own.
 */
export function UsageMeter({ value, ...props }: UsageMeterProps): JSX.Element {
  return value === undefined ? (
    <Skeleton
      decorative
      height="var(--werft-space-1-5)"
      className="w-full justify-center"
    />
  ) : (
    <Meter size="share" value={value} className="w-full" {...props} />
  );
}
