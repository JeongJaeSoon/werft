import type { ComponentProps, JSX } from "react";

import { cn } from "../foundations/cn.ts";

export type StatusDotStatus = "wait" | "run" | "idle" | "done" | "failed";

const STATUS_DOT: Record<StatusDotStatus, string> = {
  wait: "bg-(color:--werft-color-status-dot-wait)",
  run: "bg-(color:--werft-color-status-dot-run)",
  idle: "bg-(color:--werft-color-status-dot-idle)",
  done: "bg-(color:--werft-color-status-dot-done)",
  failed: "bg-(color:--werft-color-status-dot-failed)",
};

export type StatusDotProps = Omit<ComponentProps<"span">, "children"> & {
  readonly status: StatusDotStatus;
};

/**
 * A status said as a coloured dot and its name, not a badge: "● 활성".
 */
export function StatusText({
  status,
  className,
  children,
  ...props
}: Omit<ComponentProps<"span">, "children"> & {
  readonly status: StatusDotStatus;
  readonly children: string;
}): JSX.Element {
  return (
    <span
      data-slot="status-text"
      data-status={status}
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap",
        className,
      )}
      {...props}
    >
      <StatusDot status={status} />
      {children}
    </span>
  );
}

/**
 * Colour only, hidden from screen readers. The caller puts the status's name
 * beside it, as text or `sr-only`.
 */
export function StatusDot({
  status,
  className,
  ...props
}: StatusDotProps): JSX.Element {
  return (
    <span
      data-slot="status-dot"
      data-status={status}
      aria-hidden="true"
      className={cn(
        "size-2 flex-none rounded-full",
        STATUS_DOT[status],
        className,
      )}
      {...props}
    />
  );
}
