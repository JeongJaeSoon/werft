import {
  Alert,
  pressCount,
  RefusalNote,
  SayAsideContext,
  Text,
} from "@werft-ai/ui";
import {
  type JSX,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react";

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

/** What the last action on a screen came to. */
export type Outcome =
  | { readonly kind: "notice"; readonly text: string }
  | { readonly kind: "error"; readonly text: string };

/**
 * Says what a press came to without moving the page: a refusal beside the
 * button pressed, anything else over the page's foot. What no press led to,
 * such as coming back from another site, is said in place. Each new `outcome`
 * object is said once: keep it in state, not written out where it is drawn.
 */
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
  const aside = useContext(SayAsideContext);
  const notice = outcome?.kind === "notice" ? outcome.text : null;
  // Nothing was pressed before it came: it stays in place, also once
  // something is.
  const placed = useRef({ outcome, inPlace: pressCount() === 0, turn: 0 });
  if (placed.current.outcome !== outcome)
    placed.current = {
      outcome,
      inPlace: pressCount() === 0,
      turn: placed.current.turn + 1,
    };
  const inPlace = aside === null || placed.current.inPlace;
  const said = useRef<Outcome | null>(null);
  const takeBack = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (said.current === outcome) return;
    said.current = outcome;
    // What the press before came to does not stand beside this one's.
    takeBack.current?.();
    takeBack.current =
      inPlace || outcome?.kind !== "notice"
        ? null
        : aside(outcome.text, "notice");
  }, [inPlace, aside, outcome]);
  return (
    <>
      {/* Another refusal in the same words is another refusal. */}
      <RefusalNote key={placed.current.turn}>
        {outcome?.kind === "error" ? outcome.text : null}
      </RefusalNote>
      {inPlace && (notice !== null || live) ? <Notice>{notice}</Notice> : null}
    </>
  );
}

/**
 * What a button pressed to read a result (a check, a test sent) came to, good
 * or bad, in a place of its own. Put it below the button: it comes and goes
 * without moving what was pressed.
 */
export function ResultLine({
  outcome,
  pending = false,
}: {
  readonly outcome: Outcome | null;
  /** What it is doing, said there from the press until there is an outcome. */
  readonly pending?: string | false;
}): JSX.Element {
  return (
    <>
      {outcome?.kind === "error" ? <FormError>{outcome.text}</FormError> : null}
      <Notice>
        {outcome === null
          ? pending || null
          : outcome.kind === "notice"
            ? outcome.text
            : null}
      </Notice>
    </>
  );
}

/** That a press went through, over the page's foot. */
export function DoneNotice({
  children,
}: {
  readonly children: string | null | undefined;
}): JSX.Element {
  const outcome = useMemo<Outcome | null>(
    () => (children ? { kind: "notice", text: children } : null),
    [children],
  );
  return <OutcomeLine outcome={outcome} live />;
}
