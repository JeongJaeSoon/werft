import { useIsFetching } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { type ReactNode, type Ref, useEffect, useRef } from "react";
import { type Outcome, OutcomeLine } from "../../components/outcome.tsx";

export type Place =
  | "page"
  | "card"
  | "workspaceMcp"
  | "skills"
  | "credentials"
  | "releases"
  | "admins";

/** An outcome shows in the section whose button caused it. */
export interface Placed {
  readonly at: Place;
  readonly outcome: Outcome;
}

/** The outcome placed here, focused so the result is where the person is. */
export function PlacedOutcome({
  placed,
  at,
}: {
  readonly placed: Placed | null;
  readonly at: Place;
}) {
  const outcome = placed?.at === at ? placed.outcome : null;
  return (
    <TakesFocus on={outcome}>
      <OutcomeLine outcome={outcome} />
    </TakesFocus>
  );
}

/**
 * Scrolls to the section the address's hash names (an old tab's address names
 * the section that took its contents in). Sections above it fill in after the
 * first draw and push it down, so it lands once more when the reads first
 * settle. Its own component: counting reads re-renders only this.
 */
export function LandOnHash() {
  const hash = useLocation({ select: (location) => location.hash });
  const settled = useIsFetching() === 0;
  const landing = useRef<{ hash: string; again: boolean } | null>(null);
  useEffect(() => {
    if (!hash) return;
    const first = landing.current?.hash !== hash;
    if (!first && !(settled && landing.current?.again)) return;
    landing.current = { hash, again: first };
    document.getElementById(hash)?.scrollIntoView?.();
  }, [hash, settled]);
  return null;
}

/**
 * A part of a tab that an address or a button lands on; with `ref` it takes
 * focus, and `label` is what a screen reader says on landing. `anchor` is its
 * id, fixed because addresses name it.
 */
export function TabSection({
  anchor,
  ref,
  label,
  children,
}: {
  readonly anchor: string;
  readonly children: ReactNode;
} & (
  | { readonly ref?: undefined; readonly label?: undefined }
  | { readonly ref: Ref<HTMLDivElement>; readonly label: string }
)) {
  const className = "flex flex-col gap-8";
  return ref ? (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset groups form controls, this is a landing place named for focus
    <div
      id={anchor}
      ref={ref}
      role="group"
      aria-label={label}
      tabIndex={-1}
      className={className}
    >
      {children}
    </div>
  ) : (
    <div id={anchor} className={className}>
      {children}
    </div>
  );
}

/** Each new non-null `on` moves focus to what it wraps. */
export function TakesFocus({
  on,
  children,
}: {
  readonly on: unknown;
  readonly children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (on) ref.current?.focus();
  }, [on]);
  return on ? (
    <div ref={ref} tabIndex={-1}>
      {children}
    </div>
  ) : null;
}
