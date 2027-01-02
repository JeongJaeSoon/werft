import {
  type RouterHistory,
  useBlocker,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import {
  PHONE_QUERY,
  useMediaQuery,
  type WindowHistory,
  WindowHistoryContext,
} from "@werft-ai/ui";
import { type ReactNode, useCallback, useState } from "react";

/*
 * What a phone's Back does to what is open. A window that rises from the
 * bottom gets a step of the history that keeps the address; what covers the
 * whole screen is in the address itself. Either way Back takes one thing away.
 */

type Router = ReturnType<typeof useRouter>;

/** What a step of the history carries beside the router's own. */
interface StepState {
  /** The window this step was made for. */
  readonly window?: string;
  /** Which `useOpened` made this step, and where in the history it is. */
  readonly opened?: { readonly key: string; readonly at: number };
}

interface OpenWindow {
  readonly onBack: () => void;
  /** Its step, once it has one. */
  mark?: string | undefined;
}

interface Steps {
  readonly open: WindowHistory;
  /** Goes back by steps this app made itself. */
  readonly leave: (steps: number) => void;
}

/** Time for a window told to close to be gone; one still busy stays. */
const CLOSING_MS = 50;

function stepsOf(router: Router): Steps {
  const windows: OpenWindow[] = [];
  let leaving = false;
  let made = 0;

  const history: RouterHistory = router.history;

  const markHere = () =>
    (history.location.state as StepState | undefined)?.window;

  const leave = (steps: number) => {
    leaving = true;
    history.go(-steps, { ignoreBlocker: true });
  };

  // Makes the history agree with the windows that are open.
  const settle = () => {
    if (leaving) return;
    for (const window of windows) {
      if (window.mark !== undefined) continue;
      const here = markHere();
      if (here !== undefined && !windows.some(({ mark }) => mark === here)) {
        // The window before it has closed: this one takes over its step.
        window.mark = here;
        continue;
      }
      made += 1;
      window.mark = `${Date.now()}-${made}`;
      const { mark } = window;
      void router.navigate({
        to: ".",
        search: true,
        hash: true,
        state: (now) => ({ ...now, window: mark }) as never,
        resetScroll: false,
        ignoreBlocker: true,
      });
    }
    const here = markHere();
    if (here !== undefined && !windows.some(({ mark }) => mark === here))
      leave(1);
  };

  history.subscribe(({ action }) => {
    if (action.type === "PUSH" || action.type === "REPLACE") return;
    if (leaving) {
      leaving = false;
      settle();
      // Stepping back to an address that names a section, the browser gives
      // that section the focus the closed window had just given back.
      const held = document.activeElement;
      setTimeout(() => {
        const taken = document.activeElement?.id;
        if (taken && taken === location.hash.slice(1))
          (held as HTMLElement | null)?.focus({ preventScroll: true });
      });
      return;
    }
    const here = markHere();
    const at = windows.findIndex(({ mark }) => mark === here);
    for (const window of windows.slice(at + 1).reverse()) {
      window.mark = undefined;
      window.onBack();
    }
    setTimeout(settle, CLOSING_MS);
  });

  return {
    leave,
    open: (onBack) => {
      const window: OpenWindow = { onBack };
      windows.push(window);
      setTimeout(settle);
      return () => {
        windows.splice(windows.indexOf(window), 1);
        // Later, so that a window which closes to go elsewhere has gone.
        setTimeout(settle);
      };
    },
  };
}

const made = new WeakMap<Router, Steps>();
function useSteps(): Steps {
  const router = useRouter();
  let steps = made.get(router);
  if (!steps) {
    steps = stepsOf(router);
    made.set(router, steps);
  }
  return steps;
}

/** The place in the history of an entry's state. */
const placeOf = (state: unknown) =>
  (state as { readonly __TSR_index?: number } | null)?.__TSR_index ?? 0;

interface Address {
  readonly pathname: string;
  readonly search: object;
}

interface Held {
  readonly go: () => void;
  readonly stay?: () => void;
}

/**
 * Asks before a move that loses something: what it returns goes to the
 * `ConfirmDialog` that asks. `hold` asks before one the screen itself makes.
 */
export function useAskFirst(
  loses: (from: Address, to: Address) => boolean,
  /** The same for closing the tab or loading it again. */
  closing: () => boolean,
) {
  const router = useRouter();
  const steps = useSteps();
  const [held, hold] = useState<Held | null>(null);
  useBlocker({
    shouldBlockFn: ({ action, current, next }) => {
      if (!loses(current, next)) return false;
      if (action === "PUSH" || action === "REPLACE")
        return new Promise<boolean>((refuse) =>
          hold({ go: () => refuse(false), stay: () => refuse(true) }),
        );
      const to = placeOf(window.history.state);
      // The browser has moved already, and the router moves it back. The
      // question has a step of its own on a phone, which must come after that.
      window.addEventListener(
        "popstate",
        () =>
          hold({
            go: () => steps.leave(placeOf(router.history.location.state) - to),
          }),
        { once: true },
      );
      return true;
    },
    enableBeforeUnload: closing,
  });
  return {
    hold: (go: () => void) => hold({ go }),
    asking: {
      open: held !== null,
      onOpenChange: (open: boolean) => {
        if (open) return;
        held?.stay?.();
        hold(null);
      },
      onConfirm: () => {
        hold(null);
        held?.go();
      },
    },
  };
}

export function WindowSteps({ children }: { readonly children: ReactNode }) {
  return (
    <WindowHistoryContext.Provider value={useSteps().open}>
      {children}
    </WindowHistoryContext.Provider>
  );
}

export interface Opened {
  /** What was opened last; it stays picked once closed. */
  readonly id: string | undefined;
  readonly open: boolean;
  /** `beside`: what else the address says of it, where it names it. */
  readonly show: (
    id: string,
    beside?: Readonly<Record<string, string>>,
  ) => void;
  readonly setOpen: (open: boolean) => void;
}

/** For a dialog that opens `id` alone. */
export const dialogOf = ({ id: at, open, show, setOpen }: Opened, id: string) =>
  ({
    open: open && at === id,
    onOpenChange: (next: boolean) => (next ? show(id) : setOpen(false)),
  }) as const;

function idIn(search: Record<string, unknown>, key: string) {
  const value = search[key];
  // The router reads "12" and "true" in an address as what they look like.
  return typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
    ? String(value)
    : undefined;
}

/**
 * The one thing a screen has open to be looked at. On a phone it covers the
 * screen, so it is in the address, under `key`: Back closes it and a link
 * opens it. Elsewhere it stands beside the page and the address is left alone,
 * but for a screen that names its pick there at every width (`always`), or one
 * whose open panel a link opens at every width, as on a phone ("open").
 */
export function useOpened(
  key: string,
  named: boolean | "open" = false,
): Opened {
  const router = useRouter();
  const steps = useSteps();
  const phone = useMediaQuery(PHONE_QUERY, false);
  /** The panel is open while the address names what it shows. */
  const byAddress = phone || named === "open";
  const always = named === true;
  const addressed = useSearch({
    strict: false,
    select: (search) => idIn(search as Record<string, unknown>, key),
  });
  const [own, setOwn] = useState({
    id: addressed,
    open: addressed !== undefined,
  });

  const write = useCallback(
    (id: string | undefined, replace: boolean, beside = {}) => {
      const at = (router.history.location.state.__TSR_index ?? 0) + 1;
      void router.navigate({
        to: ".",
        // Not a param any route declares, so no route's types hold it.
        search: ((now: Record<string, unknown>) => {
          const { [key]: _, ...rest } = now;
          return id === undefined ? rest : { ...rest, ...beside, [key]: id };
        }) as never,
        hash: true,
        state: (now) =>
          (replace ? { ...now } : { ...now, opened: { key, at } }) as never,
        replace,
        resetScroll: false,
      });
    },
    [router, key],
  );

  const show = useCallback(
    (id: string, beside?: Readonly<Record<string, string>>) => {
      setOwn({ id, open: true });
      if (byAddress) write(id, addressed !== undefined, beside);
      else if (always) write(id, false, beside);
      else if (addressed !== undefined) write(undefined, true);
    },
    [byAddress, always, addressed, write],
  );
  const setOpen = useCallback(
    (open: boolean) => {
      // A panel with one content has a button, and nothing to name.
      if (open) return show(own.id ?? "open");
      setOwn((now) => ({ id: addressed ?? now.id, open }));
      if (addressed === undefined || (always && !phone)) return;
      const { opened, __TSR_index: here } = router.history.location
        .state as StepState & { readonly __TSR_index: number };
      // Opened here, the list is a step back; opened by a link, it is not.
      if (opened?.key === key) steps.leave(here - opened.at + 1);
      else write(undefined, true);
    },
    [addressed, always, key, own.id, phone, router, show, steps, write],
  );
  return {
    id: addressed ?? own.id,
    open: byAddress ? addressed !== undefined : own.open,
    show,
    setOpen,
  };
}
