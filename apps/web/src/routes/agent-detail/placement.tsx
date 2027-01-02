import { useLocation } from "@tanstack/react-router";
import { type ReactNode, type Ref, useEffect, useRef } from "react";
import { MAIN_CONTENT_ID } from "../../components/main.tsx";
import { type Outcome, OutcomeLine } from "../../components/outcome.tsx";
import { usePart } from "../../menu/parts.tsx";

export type Place = "page" | "history" | "admins";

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

const READER_MOVES = ["wheel", "touchstart", "keydown", "pointerdown"];
const LANDING_MS = 10_000;

/**
 * Scrolls to the section the address's hash names (an old tab's address names
 * the section that took its contents in). Sections fill in after the first draw,
 * in waves: one above it pushes it down, and its own may come only then. So it
 * lands again each time the page changes size, until the reader moves or the
 * reads have had their time.
 */
export function LandOnHash() {
  const hash = useLocation({ select: (location) => location.hash });
  // Where a part of a page starts, the page is seen from its title.
  const atTop = usePart()?.atTop ?? false;
  useEffect(() => {
    if (!hash) return;
    let marked = false;
    const land = () => {
      if (atTop) return window.scrollTo(0, 0);
      const named = document.getElementById(hash);
      named?.scrollIntoView?.();
      // A setting's row stands among many alike: the focus outlines it. In a
      // fold that is still closed it takes none, and is tried again.
      if (
        marked ||
        !named?.matches("[data-slot=setting-row],[data-slot=danger-zone-row]")
      )
        return;
      // `focusVisible` is newer than TypeScript's DOM types.
      const shown: FocusOptions & { focusVisible: boolean } = {
        preventScroll: true,
        focusVisible: true,
      };
      named.focus(shown);
      marked = document.activeElement === named;
    };
    land();
    const page = document.getElementById(MAIN_CONTENT_ID);
    if (!page) return;
    const observer = new ResizeObserver(land);
    observer.observe(page);
    const stop = () => {
      observer.disconnect();
      clearTimeout(timer);
      for (const move of READER_MOVES) window.removeEventListener(move, stop);
    };
    const timer = setTimeout(stop, LANDING_MS);
    for (const move of READER_MOVES)
      window.addEventListener(move, stop, { passive: true });
    return stop;
  }, [hash, atTop]);
  return null;
}

/**
 * A part of a tab that an address, the tab's section list or a button lands on;
 * with `ref`, `label` is what a screen reader says on landing. `anchor` is its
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
  const className = "flex scroll-mt-4 flex-col gap-8 outline-none";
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
    <div id={anchor} tabIndex={-1} className={className}>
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
