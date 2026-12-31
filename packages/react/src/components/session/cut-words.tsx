import { cn, VisibleText } from "@werft-ai/ui";
import {
  Fragment,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/** Words past a few lines are cut, with a way to the rest. */
export function CutWords({
  more,
  less,
  height = "max-h-[5lh]",
  children,
}: {
  readonly more: string;
  readonly less: string;
  readonly height?: "max-h-[5lh]" | "max-h-[3lh]";
  readonly children: ReactNode;
}) {
  const id = useId();
  const words = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const element = words.current;
    if (!element || open) return;
    const measure = () =>
      setLong(element.scrollHeight > element.clientHeight + 2);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open]);
  return (
    <>
      <div
        ref={words}
        id={id}
        // Not a line clamp, which counts no lines in Markdown's flex column.
        // The fade hides that a list's gaps leave its last line cut across.
        className={cn(
          !open && [height, "overflow-hidden"],
          !open &&
            long &&
            "[mask-image:linear-gradient(to_bottom,black_60%,transparent)]",
        )}
      >
        {children}
      </div>
      {long ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="mt-1.5 cursor-pointer rounded-control border-0 bg-transparent p-0 text-(color:--werft-color-link) text-control focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2 max-lg:min-h-11"
        >
          {open ? less : more}
        </button>
      ) : null}
    </>
  );
}

/**
 * A sentence with the words between backticks as code, and those after one
 * whose pair was cut away with the end of the sentence.
 */
export function withCode(text: string): ReactNode {
  return text.split(/`([^`\n]+)(?:`|(?<=…)$)/).map((part, at) =>
    at % 2 === 1 ? (
      <code
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one sentence, never reordered
        key={at}
        className="font-mono text-caption"
      >
        <VisibleText text={part} />
      </code>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: as above
      <Fragment key={at}>
        <VisibleText text={part} />
      </Fragment>
    ),
  );
}
