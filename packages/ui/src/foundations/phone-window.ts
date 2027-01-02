import {
  createContext,
  type MouseEvent,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

import { holdWindow } from "./hold-window.ts";
import { useMediaQuery } from "./use-media-query.ts";

/**
 * How a window opens on a phone. `page`: something that exists is opened to be
 * looked at, over the whole screen with a way back at the top left. `sheet`:
 * something is done (made, changed, picked, confirmed), and rises from the
 * bottom. Nothing opens in the middle. styles.css draws both from
 * `data-phone-window`.
 */
export type PhoneWindow = "page" | "sheet";

export const PHONE_QUERY = "(width < 48rem)";
/** Wider than a phone, but too narrow beside the menu for a table of seven columns. */
export const TABLE_LINES_QUERY = "(48rem <= width < 90rem)";
/** The same for a table of nine. */
export const WIDE_TABLE_LINES_QUERY = "(48rem <= width < 96rem)";

/** What a window that cannot be undone holds: its red button. */
const IRREVERSIBLE = "[data-variant=destructive]";
/** For this long such a window hears no press: it opens where a finger just was. */
const DEAF_MS = 300;
/** Less than this gone from the screen's foot is a browser bar, not a keyboard. */
const KEYBOARD_PX = 120;
const TYPED = "textarea, input:not([type=radio], [type=checkbox])";

/**
 * Gives an open window a step of its own in the browser's history, so a
 * phone's Back closes it and nothing else. It gets what to do on Back and
 * returns what to call once the window has closed another way. The app that
 * owns the history provides it; without one, Back leaves the page as before.
 */
export type WindowHistory = (onBack: () => void) => () => void;
export const WindowHistoryContext = createContext<WindowHistory | null>(null);

// The windows open now, the last one opened on top. A phone shows only that
// one: the others keep what is in them and come back when it closes.
const stack: HTMLElement[] = [];
function cover(): void {
  for (const [index, node] of stack.entries())
    node.toggleAttribute("data-covered", index < stack.length - 1);
}

/** One ref for the window's own and the caller's. */
export function useMergedRef<T>(
  own: (node: T | null) => void,
  given: Ref<T> | undefined,
): (node: T | null) => void {
  return useCallback(
    (node) => {
      own(node);
      if (typeof given === "function") given(node);
      else if (given) given.current = node;
    },
    [own, given],
  );
}

/** The window fills what the keyboard leaves, with what is typed in in sight. */
function followKeyboard(node: HTMLElement): () => void {
  const view = window.visualViewport;
  if (!view) return () => {};
  const fit = () => {
    const field = document.activeElement;
    const typing =
      node.contains(field) &&
      field?.matches(TYPED) === true &&
      window.innerHeight - view.height > KEYBOARD_PX;
    node.toggleAttribute("data-keyboard", typing);
    if (!typing) return;
    const under = window.innerHeight - view.height - view.offsetTop;
    node.style.setProperty("--werft-keyboard", `${Math.max(0, under)}px`);
    node.style.setProperty("--werft-seen", `${view.height}px`);
    field?.scrollIntoView({ block: "center" });
  };
  view.addEventListener("resize", fit);
  view.addEventListener("scroll", fit);
  node.addEventListener("focusin", fit);
  return () => {
    view.removeEventListener("resize", fit);
    view.removeEventListener("scroll", fit);
    node.removeEventListener("focusin", fit);
  };
}

/**
 * What a window does on a phone and nowhere else, for DialogContent and
 * SheetContent. `close` closes it as its own button would.
 */
export function usePhoneWindow({
  kind,
  close,
  keepFocus = false,
}: {
  readonly kind: PhoneWindow;
  readonly close: () => void;
  /** A search, whose field is typed in at once. */
  readonly keepFocus?: boolean | undefined;
}) {
  const phone = useMediaQuery(PHONE_QUERY, false);
  const history = useContext(WindowHistoryContext);
  // State, not a ref: the portal mounts the window a render later.
  const [node, setNode] = useState<HTMLElement | null>(null);
  const openedAt = useRef(0);
  const typed = useRef(false);
  const latest = useRef(close);
  latest.current = close;

  // A field or a red button that takes the focus by itself would raise the
  // keyboard over a window not read yet, or put a delete one key away.
  const settleFocus = () => {
    const at = document.activeElement;
    if (
      phone &&
      !keepFocus &&
      node &&
      (!node.contains(at) || at?.matches(`${TYPED}, ${IRREVERSIBLE}`))
    )
      node.focus({ preventScroll: true });
  };
  const settle = useRef(settleFocus);
  settle.current = settleFocus;

  useEffect(() => {
    if (!node) return;
    openedAt.current = performance.now();
    typed.current = false;
    stack.push(node);
    cover();
    return () => {
      stack.splice(stack.indexOf(node), 1);
      cover();
    };
  }, [node]);
  // On a phone a window stands on the bottom edge as it is.
  useEffect(
    () => (phone || !node ? undefined : holdWindow(node)),
    [phone, node],
  );
  useEffect(() => {
    if (!phone || !node) return;
    // An `autoFocus` child has the focus before the window could say no.
    if (node.contains(document.activeElement)) settle.current();
    // Or a form in it takes it a moment later. A press may put it in a field.
    const early = new AbortController();
    const { signal } = early;
    node.addEventListener("focusin", () => settle.current(), { signal });
    node.addEventListener("pointerdown", () => early.abort(), { signal });
    const heard = setTimeout(() => early.abort(), DEAF_MS);
    const unfollow = followKeyboard(node);
    return () => {
      clearTimeout(heard);
      early.abort();
      unfollow();
    };
  }, [phone, node]);
  // A page has an address of its own, so Back leaves it already.
  const step = phone && node && kind === "sheet" ? history : null;
  useEffect(() => step?.(() => latest.current()), [step]);

  return {
    phone,
    ref: setNode,
    /** Whether a press outside must leave the window open: something is typed in it. */
    holds: () => phone && typed.current,
    /** For the window's open-focus event, after the caller's own handler. */
    onOpenFocus: (event: Event) => {
      if (!phone || keepFocus) return;
      event.preventDefault();
      settleFocus();
    },
    props: {
      "data-phone-window": kind,
      onInputCapture: () => {
        typed.current = true;
      },
      onClickCapture: (event: MouseEvent) => {
        if (!phone || performance.now() - openedAt.current >= DEAF_MS) return;
        if (!node?.querySelector(IRREVERSIBLE)) return;
        event.preventDefault();
        event.stopPropagation();
      },
    },
  };
}
