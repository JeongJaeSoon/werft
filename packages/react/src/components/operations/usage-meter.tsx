import { cn, Meter, type MeterProps, Skeleton } from "@werft-ai/ui";
import type { JSX } from "react";

export type UsageMeterProps = Omit<MeterProps, "size" | "value"> & {
  /** Undefined while it is read: a placeholder of the same height. */
  readonly value: number | undefined;
};

/**
 * Every share bar of the usage screen, a nested row's too: one thickness,
 * round ends and the chart track, so no card draws its own.
 */
export function UsageMeter({
  value,
  className,
  ...props
}: UsageMeterProps): JSX.Element {
  return value === undefined ? (
    <Skeleton
      decorative
      height="var(--werft-space-1-5)"
      className={cn("w-full justify-center", className)}
    />
  ) : (
    <Meter
      size="share"
      value={value}
      className={cn("w-full", className)}
      {...props}
    />
  );
}
