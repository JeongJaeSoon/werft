import { useLocation } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useState,
} from "react";
import { useI18n } from "../i18n/i18n.tsx";

const Reveal = createContext<(() => void) | null>(null);

/** Opens the fold around the caller while something in it needs the reader. */
export function useReveal(fault: boolean) {
  const reveal = useContext(Reveal);
  useEffect(() => {
    if (fault) reveal?.();
  }, [fault, reveal]);
}

/**
 * The page's settings that are filled in once, or that only whoever runs the
 * servers can decide. Closed at first; it opens by its row, by the page's
 * contents list, by an address that names something inside, and by a fault
 * inside.
 */
export function Advanced({
  id,
  parts,
  ids,
  children,
}: {
  readonly id: string;
  /** What is inside, said while it is closed. */
  readonly parts: readonly string[];
  /** What inside an address can name. */
  readonly ids: readonly string[];
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const bodyId = useId();
  const hash = useLocation({ select: (location) => location.hash });
  const [open, setOpen] = useState(false);
  const reveal = useCallback(() => setOpen(true), []);
  const named = hash === id || ids.includes(hash);
  useEffect(() => {
    if (named) reveal();
  }, [named, reveal]);
  return (
    <section
      id={id}
      tabIndex={-1}
      aria-labelledby={titleId}
      className="scroll-mt-4 outline-none"
      // The page's contents list moves the focus here.
      onFocus={(event) => {
        if (event.target === event.currentTarget) reveal();
      }}
    >
      <h2 className="m-0">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen(!open)}
          className="flex min-h-(--werft-row-lines-min-height) w-full cursor-pointer items-center gap-3 rounded-card bg-card px-4 py-(--werft-list-row-padding-y) text-left shadow-card hover:bg-accent focus-visible:outline-2 focus-visible:outline-focus-ring"
        >
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span
              id={titleId}
              className="font-semibold text-part tracking-[-0.01em]"
            >
              {t("connection.advanced")}
            </span>{" "}
            <span className="font-normal text-description text-muted-foreground leading-5">
              {parts.join(" · ")}
            </span>
          </span>
          <ChevronDown
            strokeWidth={1.5}
            aria-hidden="true"
            className={`size-5 shrink-0 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
          />
        </button>
      </h2>
      <div id={bodyId} hidden={!open} className="mt-6">
        <Reveal.Provider value={reveal}>{children}</Reveal.Provider>
      </div>
    </section>
  );
}
