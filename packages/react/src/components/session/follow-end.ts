import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

// Closer than this to the end still counts as reading the latest line.
const SLACK_PX = 32;
// A touch flick keeps scrolling this long after the finger lifts.
const INPUT_MS = 1000;
const INPUTS = ["wheel", "touchmove", "keydown", "pointerdown"] as const;

/**
 * A chat screen's `PageFrame`: it takes the screen under the shell's notice,
 * and below md between the shell's lines on top and its bar at the foot, so
 * only the chat scrolls and the composer stays in view. min-content lets a
 * screen too short for that fall back to the page scroll.
 */
export const CHAT_FRAME =
  "h-[calc(100dvh-var(--werft-layout-mobile-header-height)-var(--werft-shell-notice-h)-var(--werft-shell-tabs-h)-var(--werft-shell-foot))] min-h-min pb-0 md:h-[calc(100dvh-var(--werft-shell-notice-h))] md:pb-0 [&>[data-slot=page-frame-body]]:min-h-0";

/**
 * The `DetailLayout` in that frame: the conversation takes the height left
 * under the head, so only it scrolls, right under the head's line, and the
 * composer stays on screen.
 */
export const CHAT_LAYOUT =
  "min-h-0 flex-1 *:relative *:h-full talk-beside:*:grid-rows-[minmax(0,1fr)]";

/**
 * The scrolling list in that layout: a scrollbar drawn over the page, as on a
 * Mac, stands in the gap beside the words and not on them.
 */
export const CHAT_SCROLL = "-me-4 pe-4";

/**
 * The `DetailPanel` in that layout, scrolling inside itself. It is out of the
 * flow because in it a long panel would raise the frame's min-content and
 * scroll the whole page.
 */
export const CHAT_PANEL =
  "talk-beside:absolute talk-beside:inset-x-0 talk-beside:top-6 talk-beside:col-start-2 talk-beside:max-h-[calc(100%-var(--spacing)*10)]";

/**
 * Keeps a scrolling list at its end while the reader is there, the way a
 * chat does. `latest` names the newest item: when it changes with the
 * reader scrolled back, the view stays put and `behind` turns true instead.
 * Any other change of height (a fold opened, the window resized) keeps the
 * end in view only if it was in view. A new `scope` (another session in
 * the same list) starts over at the end.
 */
export function useFollowEnd(scope: string, latest: string) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [behind, setBehind] = useState(false);
  const [scrollable, setScrollable] = useState(false);
  const atEnd = useRef(true);
  const seen = useRef({ scope, latest });
  // Where the list last stood, so a scroll can tell up from down.
  const lastTop = useRef(0);
  // Where the end last was while the reader was at it. Steps that each stay
  // within the slack add up against this, not against the last step.
  const endTop = useRef(0);
  // The reader's last touch of the list, and whether a pointer is down on it.
  const input = useRef({ at: Number.NEGATIVE_INFINITY, held: false });

  const moved = useCallback(
    (now: number) => input.current.held || now - input.current.at < INPUT_MS,
    [],
  );

  const pin = useCallback((list: HTMLElement) => {
    list.scrollTop = list.scrollHeight;
    lastTop.current = list.scrollTop;
    endTop.current = list.scrollTop;
  }, []);

  // Moves the list to its end if it still follows. The reader may have
  // scrolled up already with the scroll event still to come.
  const follow = useCallback(
    (list: HTMLElement) => {
      if (!atEnd.current) return false;
      // Measured from the end the reader was at, so what just arrived below
      // is not distance they went; a list shrunk under them is still at its
      // end, only clamped.
      const end = list.scrollHeight - list.clientHeight;
      if (
        list.scrollTop < end - SLACK_PX &&
        endTop.current - list.scrollTop > SLACK_PX &&
        moved(performance.now())
      ) {
        atEnd.current = false;
        return false;
      }
      pin(list);
      return true;
    },
    [moved, pin],
  );

  const toEnd = useCallback(() => {
    if (!element) return;
    pin(element);
    atEnd.current = true;
    setBehind(false);
  }, [element, pin]);

  // Before the page itself scrolls to a line: that scroll looks like no
  // input of the reader's, and the next resize would take it back.
  const leaveEnd = useCallback(() => {
    atEnd.current = false;
  }, []);

  useEffect(() => {
    if (!element) return;
    lastTop.current = element.scrollTop;
    let resized = false;
    const onInput = (event: Event) => {
      input.current.at = event.timeStamp;
      if (event.type === "pointerdown") input.current.held = true;
    };
    const onRelease = () => {
      input.current.held = false;
    };
    const onScroll = (event: Event) => {
      const gap =
        element.scrollHeight - element.scrollTop - element.clientHeight;
      if (gap <= SLACK_PX) {
        atEnd.current = true;
        endTop.current = element.scrollHeight - element.clientHeight;
        setBehind(false);
      } else if (resized && !moved(event.timeStamp)) {
        // A resize clamps the scroll, and its event lands a frame late,
        // after the next resize may have opened a gap the reader never made.
        if (atEnd.current) pin(element);
      } else if (element.scrollTop < lastTop.current) {
        atEnd.current = false;
      }
      resized = false;
      lastTop.current = element.scrollTop;
    };
    // A drag of the scrollbar may end outside the list, or outside the
    // window, which then hears only that it lost focus.
    const page = element.ownerDocument;
    const view = page.defaultView;
    for (const type of INPUTS)
      element.addEventListener(type, onInput, { passive: true });
    page.addEventListener("pointerup", onRelease);
    page.addEventListener("pointercancel", onRelease);
    view?.addEventListener("blur", onRelease);
    element.addEventListener("scroll", onScroll, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(() => {
            resized = true;
            // The next frame dispatches scroll events before its animation
            // frames, so the flag covers exactly the clamp's own event.
            requestAnimationFrame(() => {
              resized = false;
            });
            setScrollable(element.scrollHeight > element.clientHeight);
            follow(element);
          });
    observer?.observe(element);
    for (const child of element.children) observer?.observe(child);
    return () => {
      for (const type of INPUTS) element.removeEventListener(type, onInput);
      page.removeEventListener("pointerup", onRelease);
      page.removeEventListener("pointercancel", onRelease);
      view?.removeEventListener("blur", onRelease);
      element.removeEventListener("scroll", onScroll);
      observer?.disconnect();
    };
  }, [element, follow, moved, pin]);

  // Before paint, so a line that arrives at the end never shows the jump.
  useLayoutEffect(() => {
    const before = seen.current;
    seen.current = { scope, latest };
    if (scope !== before.scope) {
      // Nothing the reader did in the last session carries over.
      atEnd.current = true;
      input.current = { at: Number.NEGATIVE_INFINITY, held: false };
      setBehind(false);
    }
    if (!element) return;
    if (!follow(element) && latest !== before.latest) setBehind(true);
  }, [scope, latest, element, follow]);

  return { ref: setElement, element, behind, scrollable, toEnd, leaveEnd };
}
