import {
  Alert,
  AlertDescription,
  Button,
  type SayAside,
  SayAsideContext,
  Text,
} from "@werft-ai/ui";
import { X } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

const SHOWN_MS = 4000;
/** One with a button to press takes longer to read and to reach. */
const PRESS_MS = 10_000;
// As long as --werft-motion-leave.
const LEAVE_MS = 150;
// Below md it stands over the phone's tab line, with the gap it keeps above
// the screen's edge from md.
const PLACE =
  "pointer-events-none fixed inset-x-4 bottom-(--toast-bottom) z-[60] flex justify-center [--toast-bottom:calc(var(--werft-layout-mobile-tabbar-height)+var(--werft-space-4))] sm:inset-x-auto sm:right-6 md:[--toast-bottom:var(--werft-space-6)]";
const TOP_PLACE =
  "pointer-events-none fixed inset-x-4 top-4 z-[60] flex justify-center sm:inset-x-auto sm:right-6";

export type NotifyOptions = {
  /** Only shown, when a live region on the page already says the same. */
  readonly silent?: boolean;
  /**
   * `error` is announced at once (role=alert) and stays until dismissed; the
   * default is polite. Only for what has no button left to be said beside:
   * else it is a RefusalNote.
   */
  readonly tone?: "error";
  /**
   * For a notice no screen raised: it stands at the top, clear of a screen's
   * own, and stays until dismissed.
   */
  readonly at?: "top";
  /**
   * It holds a button: it shows longer, and does not go while the pointer or
   * the keyboard is on it.
   */
  readonly press?: boolean;
};

/**
 * A short notice floating over the page bottom. It never takes focus or
 * moves the layout. Each notice mounts a fresh region on `document.body`, so
 * a modal dialog opened earlier has not hidden it from assistive technology.
 * The answer takes the notice back, if it still shows.
 */
export type Notify = (text: ReactNode, options?: NotifyOptions) => () => void;

type Current = {
  readonly id: number;
  readonly text: ReactNode;
  readonly options: NotifyOptions;
};

export function useToast(dismissLabel?: string): {
  readonly notify: Notify;
  readonly toast: ReactNode;
} {
  const [current, setCurrent] = useState<Current | null>(null);
  // An error to act on has its own place: a later notice must not push it
  // out before it is dismissed, and it must not hide that notice either.
  const [held, setHeld] = useState<Current | null>(null);
  const [heldHeight, setHeldHeight] = useState(0);
  const count = useRef(0);
  const notify = useCallback<Notify>((text, options = {}) => {
    const set = options.tone === "error" ? setHeld : setCurrent;
    count.current += 1;
    const id = count.current;
    set({ id, text, options });
    return () => set((now) => (now?.id === id ? null : now));
  }, []);
  const dismiss = useCallback(() => setCurrent(null), []);
  const release = useCallback(() => setHeld(null), []);
  return {
    notify,
    toast: (
      <>
        {held ? (
          <Toast
            key={`held-${held.id}`}
            text={held.text}
            options={held.options}
            dismissLabel={dismissLabel}
            onHeight={setHeldHeight}
            onDone={release}
          />
        ) : null}
        {current ? (
          <Toast
            key={`current-${current.id}`}
            text={current.text}
            options={current.options}
            dismissLabel={dismissLabel}
            liftPx={held ? heldHeight : 0}
            onDone={dismiss}
          />
        ) : null}
      </>
    ),
  };
}

const NotifyContext = createContext<Notify | null>(null);

/**
 * One toast for a whole area, so a notice outlives the screen that raised it
 * (a deleted team's page is gone by the time the list says so). What a press
 * came to is said here too, once it has no button to be said beside. Inside
 * another it adds nothing: the app has one, so what a screen says stays after
 * the screen is left.
 */
export function ToastProvider(props: ToastProviderProps) {
  return useContext(NotifyContext) === null ? (
    <OwnToast {...props} />
  ) : (
    props.children
  );
}

type ToastProviderProps = {
  readonly dismissLabel: string;
  readonly children: ReactNode;
};

function OwnToast({ dismissLabel, children }: ToastProviderProps) {
  const { notify, toast } = useToast(dismissLabel);
  const aside = useCallback<SayAside>(
    (what, kind) => notify(what, kind === "error" ? { tone: "error" } : {}),
    [notify],
  );
  return (
    <NotifyContext.Provider value={notify}>
      <SayAsideContext.Provider value={aside}>
        {children}
      </SayAsideContext.Provider>
      {toast}
    </NotifyContext.Provider>
  );
}

export function useNotify(): Notify {
  const notify = useContext(NotifyContext);
  if (notify === null) throw new Error("useNotify needs a ToastProvider");
  return notify;
}

function Toast({
  text,
  options,
  dismissLabel,
  liftPx = 0,
  onHeight,
  onDone,
}: {
  readonly text: ReactNode;
  readonly options: NotifyOptions;
  readonly dismissLabel: string | undefined;
  /** The height of an error holding the corner; this sits above it. */
  readonly liftPx?: number;
  /** Reports this toast's height, for the one that sits above it. */
  readonly onHeight?: (height: number) => void;
  readonly onDone: () => void;
}) {
  const error = options.tone === "error";
  const top = options.at === "top";
  const persistent = top || error;
  const press = options.press === true;
  const region = useRef<HTMLElement | null>(null);
  const setRegion = (node: HTMLElement | null) => {
    region.current = node;
  };
  // The last place the keyboard was outside the toast: the dismiss button is
  // removed with it, and focus must not fall to <body>.
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    opener.current = document.activeElement;
    const track = (event: FocusEvent) => {
      if (!region.current?.contains(event.target as Node))
        opener.current = event.target as Element;
    };
    document.addEventListener("focusin", track);
    return () => document.removeEventListener("focusin", track);
  }, []);
  useEffect(() => {
    const node = region.current;
    if (!onHeight || !node || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() =>
      onHeight(node.getBoundingClientRect().height),
    );
    watch.observe(node);
    return () => watch.disconnect();
  }, [onHeight]);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (!leaving) return;
    const gone = setTimeout(onDone, LEAVE_MS);
    return () => clearTimeout(gone);
  }, [leaving, onDone]);
  const dismiss = () => {
    setLeaving(true);
    const back = opener.current;
    if (back instanceof HTMLElement && back.isConnected) back.focus();
    // The control may be gone or disabled by now: the page's own landmark
    // (focusable, see components/main.tsx) keeps the keyboard in the page.
    const now = document.activeElement;
    if (!now || now === document.body || now.closest("[data-slot=toast]"))
      document.querySelector<HTMLElement>("main")?.focus();
  };
  const place = {
    className: top ? TOP_PLACE : PLACE,
    ref: setRegion,
    style:
      liftPx > 0
        ? { bottom: `calc(var(--toast-bottom) + ${liftPx}px + 0.5rem)` }
        : undefined,
  };
  // The region exists empty first: a live region inserted with its text
  // already in it is not announced by every screen reader.
  const [shown, setShown] = useState<ReactNode>("");
  useEffect(() => {
    const fill = setTimeout(() => setShown(text), 50);
    let done: ReturnType<typeof setTimeout> | undefined;
    const leave = () => {
      const node = region.current;
      const used =
        press &&
        (node?.contains(document.activeElement) ||
          node?.querySelector("[data-toast-box]:hover"));
      if (used) done = setTimeout(leave, SHOWN_MS);
      else setLeaving(true);
    };
    if (!persistent) done = setTimeout(leave, press ? PRESS_MS : SHOWN_MS);
    return () => {
      clearTimeout(fill);
      clearTimeout(done);
    };
  }, [text, persistent, press]);
  const motion = {
    "data-toast-box": "",
    "data-leaving": leaving ? "" : undefined,
  };
  const box = "pointer-events-auto max-w-sm shadow-pop";
  const card =
    "rounded-card border bg-popover px-4 py-3 text-popover-foreground";
  const close = persistent ? (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="-my-1 -me-2 flex-none"
      aria-label={dismissLabel}
      onClick={dismiss}
    >
      <X aria-hidden="true" />
    </Button>
  ) : null;
  const body = !shown ? null : error ? (
    <Alert variant="red" className={`${box} bg-popover`} {...motion}>
      {/* The alert's content column stacks its children: the row keeps the
          dismiss button beside the words. */}
      <div className="flex items-start gap-2">
        <AlertDescription className="min-w-0 flex-1">{shown}</AlertDescription>
        {close}
      </div>
    </Alert>
  ) : top ? (
    <div className={`${box} ${card} flex items-start gap-2`} {...motion}>
      <Text className="min-w-0 flex-1">{shown}</Text>
      {close}
    </div>
  ) : (
    <Text className={`${box} ${card}`} {...motion}>
      {shown}
    </Text>
  );
  return createPortal(
    options.silent && !error ? (
      <div aria-hidden="true" data-slot="toast" {...place}>
        {body}
      </div>
    ) : error ? (
      // aria-live is explicit: a modal dialog opened later hides every
      // sibling of its content from assistive technology except live regions.
      <div
        role="alert"
        aria-live="assertive"
        data-slot="toast"
        data-tone="error"
        {...place}
      >
        {body}
      </div>
    ) : (
      <output aria-live="polite" data-slot="toast" {...place}>
        {body}
      </output>
    ),
    document.body,
  );
}
