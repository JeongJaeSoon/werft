import { CircleAlert } from "lucide-react";
import {
  createContext,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  followRefusals,
  hearPresses,
  lostKeyboard,
  type Press,
  refusalCount,
  refusedPress,
  standing,
} from "../foundations/pressed.ts";
import { Popover, PopoverAnchor, PopoverContent } from "./popover.tsx";

/**
 * Says something away from the page's content: over the page's foot. An error
 * said this way stays until dismissed. The answer takes it back.
 */
export type SayAside = (
  what: ReactNode,
  kind: "error" | "notice",
) => () => void;

/** Set by the app; without it what has no button to stand by is said in place. */
export const SayAsideContext = createContext<SayAside | null>(null);

type Place =
  | {
      readonly at: "button";
      readonly button: HTMLElement;
      /** A new one each time it opens, so it is read out each time. */
      readonly turn: number;
    }
  | { readonly at: "here" | "aside" | "closed" };

/** Only one is open on the page: opening one closes the one before. */
let closeOpen: (() => void) | null = null;

export interface RefusalNoteProps {
  /** For the `aria-describedby` of the field it is about. */
  readonly id?: string | undefined;
  /** Why the press was refused; nothing while there is no refusal. */
  readonly children?: ReactNode;
  /** One link to what would help, on the line after. */
  readonly link?: ReactNode;
  /** The words of the service outside that refused it, under ours. */
  readonly detail?: ReactNode;
}

/**
 * Why a press was refused, in a note beside the button that was pressed. It
 * takes no room, so nothing on the page moves. Put it anywhere on the screen
 * that owns the write.
 *
 * It stays until the next press, Escape or an edit of what was sent. A button
 * gone from the page hands its reason to `SayAsideContext`; a refusal no
 * press led to is said in place.
 */
export function RefusalNote({
  children,
  ...rest
}: RefusalNoteProps): JSX.Element | null {
  hearPresses();
  if (
    children === undefined ||
    children === null ||
    children === false ||
    children === ""
  )
    return null;
  return <Note {...rest}>{children}</Note>;
}

function Note({ id, children, link, detail }: RefusalNoteProps): JSX.Element {
  const aside = useContext(SayAsideContext);
  const [place, setPlace] = useState<Place>({ at: "closed" });
  const pressed = useRef<Press | null>(null);
  const told = useRef({ children, link, detail, aside });
  told.current = { children, link, detail, aside };
  const refusal = useSyncExternalStore(
    followRefusals,
    refusalCount,
    refusalCount,
  );

  const show = useRef(() => {
    const press = pressed.current;
    const button = press && standing(press);
    if (button)
      return setPlace((was) => ({
        at: "button",
        button,
        turn: was.at === "button" ? was.turn + 1 : 0,
      }));
    const said = told.current;
    if (!press || !said.aside) return setPlace({ at: "here" });
    said.aside(
      <>
        {said.children}
        {said.detail ? <span className="block">{said.detail}</span> : null}
        {said.link ? <span className="block">{said.link}</span> : null}
      </>,
      "error",
    );
    setPlace({ at: "aside" });
  }).current;

  const words = typeof children === "string" ? children : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: other words are another refusal
  useLayoutEffect(() => {
    pressed.current = refusedPress();
    show();
  }, [show, words]);
  // The same words again, from the same button.
  const seen = useRef(refusal);
  useLayoutEffect(() => {
    if (seen.current === refusal) return;
    seen.current = refusal;
    const next = refusedPress();
    if (next?.[0] !== undefined && next[0] === pressed.current?.[0]) show();
  }, [refusal, show]);

  if (place.at === "here")
    return (
      <div
        id={id}
        role="alert"
        className="text-body text-destructive wrap-anywhere"
      >
        {children}
        {detail ? <div>{detail}</div> : null}
        {link ? <div>{link}</div> : null}
      </div>
    );
  if (place.at !== "button") return <></>;
  return (
    <Beside
      key={place.turn}
      id={id}
      button={place.button}
      link={link}
      detail={detail}
      onClose={() => setPlace({ at: "closed" })}
      onAgain={show}
      onGone={show}
    >
      {children}
    </Beside>
  );
}

/** A bar kept at the screen's foot, which a note stands over, not in. */
function barOf(button: HTMLElement): HTMLElement | null {
  for (
    let at = button.parentElement;
    at && at !== document.body && !at.matches('[role$="dialog"]');
    at = at.parentElement
  ) {
    const { position, bottom } = getComputedStyle(at);
    if ((position === "sticky" || position === "fixed") && bottom === "0px")
      return at;
  }
  return null;
}

/** What floating-ui measures; the element inside tells it what scrolls. */
function measure(button: HTMLElement) {
  const bar = barOf(button);
  return {
    contextElement: button,
    getBoundingClientRect: () => {
      const box = button.getBoundingClientRect();
      if (!bar) return box;
      const { top, height } = bar.getBoundingClientRect();
      return new DOMRect(box.x, top, box.width, height);
    },
  };
}

const FIELD = "input, textarea, select, [contenteditable]";
const TABBABLE =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

function Beside({
  id,
  button,
  children,
  link,
  detail,
  onClose,
  onAgain,
  onGone,
}: RefusalNoteProps & {
  readonly button: HTMLElement;
  readonly onClose: () => void;
  /** Pressed again and refused again, without a word of it changing. */
  readonly onAgain: () => void;
  readonly onGone: () => void;
}): JSX.Element {
  const [drawn] = useState(() => button.getBoundingClientRect().width > 0);
  const anchor = useRef(measure(button));
  const linkRow = useRef<HTMLDivElement>(null);
  const on = useRef({ onClose, onAgain, onGone });
  on.current = { onClose, onAgain, onGone };

  useEffect(() => {
    const close = () => on.current.onClose();
    closeOpen?.();
    closeOpen = close;
    if (lostKeyboard(button)) button.focus({ preventScroll: true });

    const edited = (event: Event) => {
      if (event.target instanceof Element && event.target.matches(FIELD))
        close();
    };
    const tab = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const from = document.activeElement;
      const next = linkRow.current?.querySelector<HTMLElement>("a, button");
      if (next && from === button && !event.shiftKey) {
        event.preventDefault();
        next.focus();
        return;
      }
      // The note is a layer over the window, whose own hold on the keyboard
      // rests meanwhile.
      const inWindow = button
        .closest('[role$="dialog"]')
        ?.querySelectorAll<HTMLElement>(TABBABLE);
      if (!inWindow?.length) return;
      const [edge, other] = event.shiftKey
        ? [inWindow[0], inWindow[inWindow.length - 1]]
        : [inWindow[inWindow.length - 1], inWindow[0]];
      if (from !== edge) return;
      event.preventDefault();
      other?.focus();
    };
    const again = (event: Event) => {
      if (!(event.target instanceof Node) || !button.contains(event.target))
        return;
      close();
      // Refused again without a word of it changing, unless it is at work.
      setTimeout(() => {
        if (
          button.isConnected &&
          !button.matches(":disabled, [aria-disabled='true']")
        )
          on.current.onAgain();
      });
    };
    const gone = new MutationObserver(() => {
      if (!button.isConnected) on.current.onGone();
    });
    document.addEventListener("input", edited);
    document.addEventListener("keydown", tab, true);
    document.addEventListener("click", again, true);
    gone.observe(document.body, { childList: true, subtree: true });
    return () => {
      if (closeOpen === close) closeOpen = null;
      document.removeEventListener("input", edited);
      document.removeEventListener("keydown", tab, true);
      document.removeEventListener("click", again, true);
      gone.disconnect();
    };
  }, [button]);

  // From the link the keyboard goes on from the button, as if the link stood
  // right after it.
  const leaveLink = (event: ReactKeyboardEvent) => {
    if (event.key !== "Tab") return;
    event.stopPropagation();
    if (event.shiftKey) event.preventDefault();
    button.focus();
  };

  return (
    <Popover
      open={true}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent
        role="alert"
        {...(id ? { id } : {})}
        data-refusal-note=""
        side="top"
        // Out of sight with its button, but not for want of a layout.
        hideWhenDetached={drawn}
        className="flex max-h-[40dvh] gap-1.5 overflow-y-auto"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onFocusOutside={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => {
          const target = event.target;
          if (!(target instanceof Element)) return;
          const field = target.closest(FIELD);
          const form = button.closest('form, [role$="dialog"]');
          if ((field && form?.contains(field)) || button.contains(target))
            event.preventDefault();
        }}
      >
        <CircleAlert
          aria-hidden="true"
          className="mt-px size-3.5 flex-none text-destructive"
        />
        <div className="min-w-0 wrap-anywhere">
          {children}
          {detail ? <div className="mt-1">{detail}</div> : null}
          {link ? (
            // biome-ignore lint/a11y/noStaticElementInteractions: only passes the keyboard on from the link inside
            <div ref={linkRow} className="mt-1" onKeyDown={leaveLink}>
              {link}
            </div>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
