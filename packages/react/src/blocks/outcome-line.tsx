import { cn } from "@werft-ai/ui";
import type { Ref } from "react";

/** `sent` is only announced: the chat already shows the message. */
export type Outcome = {
  readonly kind: "notice" | "sent" | "error";
  readonly text: string;
};

export function OutcomeLine({
  outcome,
  ref,
  className,
}: {
  readonly outcome: Outcome | null;
  readonly ref?: Ref<HTMLOutputElement>;
  readonly className?: string | undefined;
}) {
  // Always mounted, so a screen reader hears the line when it changes.
  return (
    <output
      ref={ref}
      tabIndex={-1}
      className={cn(
        outcome?.kind === "error"
          ? "m-0 text-destructive text-body"
          : "m-0 text-muted-foreground text-body",
        className,
        outcome?.kind === "sent" && "sr-only",
      )}
    >
      {outcome?.text}
    </output>
  );
}
