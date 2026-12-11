import { Alert, Text } from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

export function FormError({
  children,
}: {
  readonly children: ReactNode;
}): JSX.Element {
  return (
    // A refusal can carry an id with nowhere to break, which would widen a
    // dialog past its own buttons.
    <Text role="alert" className="text-destructive wrap-anywhere">
      {children}
    </Text>
  );
}

/**
 * What an action came to, as a live region. Without children it stays
 * mounted but out of sight, so text put in later is still read out.
 */
export function Notice({
  children,
}: {
  readonly children?: ReactNode;
}): JSX.Element {
  const shown = children !== null && children !== undefined && children !== "";
  return (
    <Alert
      asChild
      variant="blue"
      icon={shown ? undefined : null}
      className={shown ? undefined : "sr-only"}
    >
      <output>{children}</output>
    </Alert>
  );
}

/** What the last action on a screen came to, shown above its content. */
export type Outcome =
  | { readonly kind: "notice"; readonly text: string }
  | { readonly kind: "error"; readonly text: string };

export function OutcomeLine({
  outcome,
  live = false,
}: {
  readonly outcome: Outcome | null;
  /**
   * Keep the notice region mounted while there is no notice, so a screen
   * reader hears one that arrives later.
   */
  readonly live?: boolean;
}): JSX.Element {
  const error = outcome?.kind === "error" ? outcome.text : null;
  const notice = outcome?.kind === "notice" ? outcome.text : null;
  return (
    <>
      {error === null ? null : <FormError>{error}</FormError>}
      {notice !== null || live ? <Notice>{notice}</Notice> : null}
    </>
  );
}
