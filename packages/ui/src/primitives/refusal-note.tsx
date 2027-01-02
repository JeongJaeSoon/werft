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
  pressCount,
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
      /** What it is drawn beside: the field to put right, else the button. */
      readonly by: HTMLElement;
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
  /**
   * The one field the reason is about, asked for as the note opens: it stands
   * over that field while all of it is in sight, else beside the button.
   */
  readonly over?: (() => HTMLElement | null) | undefined;
}

/**
 * Why a press was refused, in a note beside the button that was pressed, or
 * over the one field it is about. It takes no room, so nothing on the page
 * moves. Put it anywhere on the screen that owns the write.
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

/** A note of a few lines, with what it keeps from its field and the edge. */
const ROOM = 96;

/** All of it is on screen with nothing over it, and room above or below. */
function inSight(field: HTMLElement): boolean {
  const { x, top, bottom, width, height } = field.getBoundingClientRect();
  if (!width || !height || (top < ROOM && innerHeight - bottom < ROOM))
    return false;
  // A field at rest while its answer is awaited lets the pointer through to
  // what holds it.
  const holder = field.parentElement ?? field;
  return [top + 1, bottom - 1].every((y) =>
    holder.contains(document.elementFromPoint(x + width / 2, y)),
  );
}

function Note({
  id,
  children,
  link,
  detail,
  over,
}: RefusalNoteProps): JSX.Element {
  const aside = useContext(SayAsideContext);
  const [place, setPlace] = useState<Place>({ at: "closed" });
  const pressed = useRef<Press | null>(null);
  const told = useRef({ children, link, detail, aside, over });
  told.current = { children, link, detail, aside, over };
  /** The note as it stands open, until the person closes it. */
  const open = useRef<{
    readonly button: HTMLElement;
    readonly presses: number;
    readonly page: string;
  } | null>(null);
  const refusal = useSyncExternalStore(
    followRefusals,
    refusalCount,
    refusalCount,
  );

  const sayAside = useRef(() => {
    const said = told.current;
    said.aside?.(
      <>
        {said.children}
        {said.detail ? <span className="block">{said.detail}</span> : null}
        {said.link ? <span className="block">{said.link}</span> : null}
      </>,
      "error",
    );
  }).current;
  const show = useRef(() => {
    const press = pressed.current;
    const button = press && standing(press);
    const said = told.current;
    open.current = button
      ? { button, presses: pressCount(), page: location.href }
      : null;
    if (button) {
      const field = said.over?.();
      return setPlace((was) => ({
        at: "button",
        button,
        by: field && inSight(field) ? field : button,
        turn: was.at === "button" ? was.turn + 1 : 0,
      }));
    }
    if (!press || !said.aside) return setPlace({ at: "here" });
    sayAside();
    setPlace({ at: "aside" });
  }).current;
  // The row it was in went with its button, as a list read again after the
  // refusal has it, and not by anything the person did.
  useEffect(
    () => () => {
      const was = open.current;
      if (
        was &&
        !was.button.isConnected &&
        was.presses === pressCount() &&
        was.page === location.href
      )
        sayAside();
    },
    [sayAside],
  );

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
      by={place.by}
      link={link}
      detail={detail}
      onClose={() => {
        open.current = null;
        setPlace({ at: "closed" });
      }}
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

/**
 * The window at a phone's foot that the button ends. What it asks stands right
 * over the button, so the note stands over the window.
 */
function sheetOf(button: HTMLElement): HTMLElement | null {
  const sheet = button
    .closest('[data-slot="dialog-footer"], [data-window-foot]')
    ?.closest<HTMLElement>('[role$="dialog"]');
  return sheet && sheet.getBoundingClientRect().width >= innerWidth
    ? sheet
    : null;
}

/** What floating-ui measures; the element inside tells it what scrolls. */
function measure(by: HTMLElement) {
  const bar = barOf(by);
  const sheet = sheetOf(by);
  return {
    contextElement: by,
    getBoundingClientRect: () => {
      const over = sheet?.getBoundingClientRect();
      if (over && over.top >= ROOM) return over;
      const box = by.getBoundingClientRect();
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
  by,
  children,
  link,
  detail,
  onClose,
  onAgain,
  onGone,
}: Omit<RefusalNoteProps, "over"> & {
  readonly button: HTMLElement;
  readonly by: HTMLElement;
  readonly onClose: () => void;
  /** Pressed again and refused again, without a word of it changing. */
  readonly onAgain: () => void;
  readonly onGone: () => void;
}): JSX.Element {
  const [drawn] = useState(() => by.getBoundingClientRect().width > 0);
  const anchor = useRef(measure(by));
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
      const look = () => {
        if (
          button.isConnected &&
          !button.matches(":disabled, [aria-disabled='true']")
        )
          on.current.onAgain();
      };
      // Refused again without a word of it changing, unless it is at work: a
      // mutation says so in a timeout of its own, set after this one.
      setTimeout(() => setTimeout(look));
    };
    const gone = new MutationObserver(() => {
      if (!button.isConnected || !by.isConnected) on.current.onGone();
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
  }, [button, by]);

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
        // Out of sight with what it is beside, but not for want of a layout.
        hideWhenDetached={drawn}
        className="flex max-h-[min(40dvh,var(--radix-popover-content-available-height))] gap-2 overflow-y-auto"
        // A window under it holds what scrolls outside of it still.
        onWheel={(event) => event.stopPropagation()}
        onTouchMove={(event) => event.stopPropagation()}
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
