import { afterAll, afterEach } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

import type { UserEvent } from "@testing-library/user-event";

import { forgetPresses, refusedPress } from "../foundations/pressed.ts";
import { forgetCounting, printNodesBriefly } from "./brief-nodes.ts";

/*
 * Three constraints shape this helper.
 *
 * 1. `bun test` runs the whole repo in one process, and happy-dom's registrator
 *    replaces fetch/Request/Response/setTimeout as well as the DOM. Leaving it
 *    installed would hand the API and worker suites a fake network, so each
 *    file registers on the way in and gives the globals back on the way out.
 *    The module is cached across files, hence the explicit `registered` latch.
 *
 * 2. Libraries decide at *import* time whether a DOM exists — Radix's
 *    `useLayoutEffect` degrades to a no-op (its portals then never mount) and
 *    Testing Library captures `document` into its defaults. So anything that
 *    reaches for the DOM while loading must be imported *after* `setupDom()`,
 *    which is why it hands back Testing Library itself. Plain components have
 *    no such rule and are imported normally.
 */
let registered = false;

/*
 * 3. The registrator also swaps in the window's timers, and the window dies
 *    with `unregister`. React's scheduler and other libraries keep the timers
 *    they found when they first loaded, so a second DOM file in the same run
 *    rendered once and then never ran an effect or an update again. The
 *    runtime's own timers outlive every window, so they go back on the global,
 *    but tracked: whatever a file left pending (Radix schedules a focus event
 *    on unmount) is cancelled when its window closes instead of firing into
 *    the next file's DOM.
 */
const runtime = {
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  setInterval: globalThis.setInterval,
  clearInterval: globalThis.clearInterval,
  setImmediate: globalThis.setImmediate,
  clearImmediate: globalThis.clearImmediate,
  queueMicrotask: globalThis.queueMicrotask,
};
type Pending = ReturnType<typeof setTimeout> | ReturnType<typeof setImmediate>;
const pendingTimeouts = new Set<Pending>();
const pendingImmediates = new Set<Pending>();

const trackedTimers = {
  setTimeout: ((
    callback: (...args: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
  ) => {
    const id = runtime.setTimeout(() => {
      pendingTimeouts.delete(id);
      callback(...args);
    }, ms);
    pendingTimeouts.add(id);
    return id;
  }) as typeof setTimeout,
  clearTimeout: ((id?: Parameters<typeof clearTimeout>[0]) => {
    pendingTimeouts.delete(id as Pending);
    runtime.clearTimeout(id);
  }) as typeof clearTimeout,
  setInterval: ((
    callback: (...args: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
  ) => {
    const id = runtime.setInterval(callback, ms, ...args);
    pendingTimeouts.add(id);
    return id;
  }) as typeof setInterval,
  clearInterval: ((id?: Parameters<typeof clearInterval>[0]) => {
    pendingTimeouts.delete(id as Pending);
    runtime.clearInterval(id);
  }) as typeof clearInterval,
  setImmediate: ((
    callback: (...args: unknown[]) => void,
    ...args: unknown[]
  ) => {
    const id = runtime.setImmediate(() => {
      pendingImmediates.delete(id);
      callback(...args);
    });
    pendingImmediates.add(id);
    return id;
  }) as typeof setImmediate,
  clearImmediate: ((id?: Parameters<typeof clearImmediate>[0]) => {
    pendingImmediates.delete(id as Pending);
    runtime.clearImmediate(id);
  }) as typeof clearImmediate,
  queueMicrotask: runtime.queueMicrotask,
};

/*
 * React's scheduler posts its work loop as an immediate and counts the loop as
 * running until it fires. Cancelling it left that mark set, and the next file
 * never rendered an update made outside act() again; firing it after
 * unregister reaches for a window that is gone. So it runs out here, while the
 * window lives, and only a loop that will not settle is cancelled.
 */
async function drainImmediates() {
  for (let round = 0; round < 50 && pendingImmediates.size > 0; round++)
    await new Promise((resolve) => runtime.setImmediate(resolve));
}

function cancelPendingTimers() {
  for (const id of pendingTimeouts) runtime.clearTimeout(id as never);
  for (const id of pendingImmediates) runtime.clearImmediate(id as never);
  pendingTimeouts.clear();
  pendingImmediates.clear();
}

export interface DomOptions {
  /** Viewport width; the responsive snapshots use 360 / 768 / 1440. */
  readonly width?: number;
  readonly height?: number;
}

export type TestingLibrary = typeof import("@testing-library/react");

export async function setupDom({
  width = 1440,
  height = 900,
}: DomOptions = {}): Promise<TestingLibrary> {
  if (!registered) {
    GlobalRegistrator.register({ url: "https://ui.test/", width, height });
    Object.assign(globalThis, trackedTimers);
    // Here as well as in the preload, which `bun test` in a package's folder
    // does not read.
    printNodesBriefly({ Node, Event, NodeList, HTMLCollection });
    registered = true;
  }
  setViewport({ width, height });

  const testingLibrary = await import("@testing-library/react");
  // Loaded here, or the first setupUser() of a file loads it after the test
  // rendered, and what the screen does meanwhile happens outside act().
  await import("@testing-library/user-event");

  afterEach(() => {
    testingLibrary.cleanup();
    forgetPresses();
    forgetCounting();
  });

  afterAll(async () => {
    if (!registered) return;
    registered = false;
    await drainImmediates();
    cancelPendingTimers();
    await GlobalRegistrator.unregister();
  });

  return liveTesting();
}

/** Testing Library on the window `setupDom` put up, for a helper outside the test file. */
export async function liveTesting(): Promise<TestingLibrary> {
  const testingLibrary = await import("@testing-library/react");
  // Testing Library's own `screen` is bound to the document that existed when
  // it first loaded, which an earlier file's window took with it.
  const screen = new Proxy(testingLibrary.screen, {
    get: (_target, key) =>
      Reflect.get(testingLibrary.within(document.body), key),
  });
  return { ...testingLibrary, screen };
}

/**
 * Lets `ms` pass while the screen goes on, as Testing Library's `waitFor` does
 * between two looks. For a test that nothing more happens: a bare timer has
 * React warn of every update meanwhile, and act() would hold them all back.
 */
export async function letPass(ms: number): Promise<void> {
  const { getConfig } = await import("@testing-library/react");
  await getConfig().asyncWrapper(
    () => new Promise((resolve) => setTimeout(resolve, ms)),
  );
}

/** The reason beside the button just pressed, once it shows; other alerts may stand on the screen. */
export async function refusalNote(): Promise<HTMLElement> {
  const { waitFor } = await import("@testing-library/react");
  return waitFor(() => {
    const note = document.querySelector<HTMLElement>("[data-refusal-note]");
    if (!note) throw new Error("no refusal note shows");
    return note;
  });
}

/** The button the open note stands by, whatever was pressed since. */
export const refusedFrom = (): HTMLElement | null =>
  refusedPress()?.[0] ?? null;

/** Presses a button that cannot be used yet, and reads why. */
export async function whyNot(
  user: UserEvent,
  button: HTMLElement,
): Promise<string | null> {
  if (button.getAttribute("aria-disabled") !== "true")
    throw new Error("the button can be used");
  await user.click(button);
  const { waitFor } = await import("@testing-library/react");
  return waitFor(() => {
    // Hidden from readers, who get it as the button's description.
    const note = document.querySelector('[role="tooltip"]');
    if (!note) throw new Error("no reason shows");
    return note.textContent;
  });
}

/** A withheld button's reason as readers get it: its description. */
export function reasonOf(button: HTMLElement): string | undefined {
  const said = (button.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .flatMap((id) => document.getElementById(id)?.textContent ?? []);
  return said.length > 0 ? said.join(" ") : undefined;
}

/** Opens what a setting row has no room for, and hands over its window. */
export async function rowDetails(
  user: UserEvent,
  row: HTMLElement,
): Promise<HTMLElement> {
  const button = row.querySelector<HTMLElement>(
    "[data-slot=setting-row-below] button",
  );
  if (!button) throw new Error("the row has nothing more to read");
  await user.click(button);
  const { screen } = await liveTesting();
  return screen.findByRole("dialog");
}

interface HappyDomWindow {
  readonly happyDOM: {
    setViewport(viewport: { width: number; height: number }): void;
  };
}

export function setViewport({ width, height }: Required<DomOptions>): void {
  (window as unknown as HappyDomWindow).happyDOM.setViewport({ width, height });
}

/** Moves the viewport and waits for the media query listeners, which happy-dom tells a tick later. */
export async function resizeViewport(
  width: number,
  height = 900,
): Promise<void> {
  const { act } = await import("@testing-library/react");
  await act(async () => {
    setViewport({ width, height });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/**
 * user-event resolves its default document when the module first loads, which
 * may be a window this file has since torn down. Naming the live one keeps the
 * session pointed at the DOM the test is actually looking at.
 */
export async function setupUser(): Promise<UserEvent> {
  const { default: userEvent } = await import("@testing-library/user-event");
  return userEvent.setup({ document });
}

/**
 * happy-dom answers `matchMedia` from its own viewport, which has no opinion on
 * `prefers-reduced-motion`. Tests state the preference outright.
 */
export function stubPrefersReducedMotion(reduce: boolean): () => void {
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    // Width queries still follow the viewport.
    matches: query.includes("prefers-reduced-motion: reduce")
      ? reduce
      : original.call(window, query).matches,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  return () => {
    window.matchMedia = original;
  };
}
