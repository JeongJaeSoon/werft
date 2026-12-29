import { cn, RefusalNote } from "@werft-ai/ui";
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
  settled = false,
}: {
  readonly outcome: Outcome | null;
  readonly ref?: Ref<HTMLOutputElement>;
  readonly className?: string | undefined;
  /**
   * A refusal here is about what can no longer be answered, so it stays in
   * place; otherwise it stands beside the button to press again.
   */
  readonly settled?: boolean;
}) {
  const beside = outcome?.kind === "error" && !settled;
  // Always mounted, so a screen reader hears the line when it changes.
  return (
    <>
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
        {beside ? null : outcome?.text}
      </output>
      <RefusalNote>{beside ? outcome.text : null}</RefusalNote>
    </>
  );
}
